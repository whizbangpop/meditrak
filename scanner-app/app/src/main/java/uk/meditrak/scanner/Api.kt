package uk.meditrak.scanner

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

data class Connection(val url: String, val key: String, val cfId: String = "", val cfSecret: String = "") {
    val insecure get() = !url.startsWith("https://")

    companion object {
        /** From the QR code on Meditrak's Profile page; null if it's some other barcode */
        fun fromPairingCode(raw: String): Connection? = try {
            val j = JSONObject(raw)
            of(j.getString("meditrak"), j.getString("key"), j.optString("cf_id"), j.optString("cf_secret"))
        } catch (e: JSONException) {
            null
        }

        fun of(address: String, key: String, cfId: String = "", cfSecret: String = ""): Connection? {
            var url = address.trim().trimEnd('/')
            if (!url.contains("://")) url = "https://$url"
            val ok = runCatching { URL(url).run { host.isNotEmpty() && protocol in listOf("http", "https") } }.getOrDefault(false)
            // Headers can't hold line breaks or spaces, so a mistyped key is refused here
            val headers = listOf(key.trim(), cfId.trim(), cfSecret.trim())
            if (!ok || headers[0].isEmpty() || headers.any { h -> h.any { it <= ' ' || it > '~' } }) return null
            return Connection(url, headers[0], headers[1], headers[2])
        }
    }
}

/** offline = no reply, so a save may or may not have gone through */
class ApiException(message: String, val code: String? = null, val offline: Boolean = false) : Exception(message)

data class Med(val id: Long, val name: String, val label: String, val form: String, val strength: Double, val unit: String, val stopped: Boolean)
data class Box(val id: Long, val lot: String?, val expiry: LocalDate?, val remaining: Double)
data class PlanSlot(val scheduled: Double, val inTray: Double, val open: Boolean)
data class PlanDay(val date: LocalDate, val am: PlanSlot, val pm: PlanSlot)
data class MedDetail(val med: Med, val boxes: List<Box>, val free: Double, val plan: List<PlanDay>)
data class Lookup(val code: String, val expiry: LocalDate?, val lot: String?, val prescription: Boolean, val detail: MedDetail?, val packQuantity: Double?)
data class Status(
    val person: String, val amTime: String, val pmTime: String,
    val units: List<String>, val reasons: List<String>, val meds: List<Med>,
)
data class TrayItem(val id: Long, val name: String, val strength: String, val amount: String, val status: String, val reason: String?)
data class TrayDay(val today: LocalDate, val date: LocalDate, val am: List<TrayItem>, val pm: List<TrayItem>)

class Api(private val conn: Connection) {
    suspend fun status(): Status = get("status").run {
        Status(
            getString("person"), getString("tray_am_time"), getString("tray_pm_time"),
            strings("strength_units"), strings("reasons"), objects("medications").map(::med),
        )
    }

    suspend fun saveTimes(am: String, pm: String) {
        post("settings", JSONObject().put("tray_am_time", am).put("tray_pm_time", pm))
    }

    suspend fun lookup(barcode: String): Lookup = post("lookup", JSONObject().put("barcode", barcode)).run {
        Lookup(
            getString("code"), date("expiry"), text("lot"), getBoolean("prescription"),
            optJSONObject("medication")?.let(::detail), number("pack_quantity"),
        )
    }

    suspend fun medication(id: Long): MedDetail = detail(get("medications/$id"))
    suspend fun received(body: JSONObject): JSONObject = post("received", body)
    suspend fun fillTray(body: JSONObject): JSONObject = post("tray/fill", body)

    suspend fun tray(date: LocalDate?): TrayDay = get("tray?days=1" + (date?.let { "&from=$it" } ?: "")).run {
        val day = objects("days").first()
        fun items(slot: String) = day.objects(slot).map {
            TrayItem(it.getLong("id"), it.getString("name"), it.getString("strength"), it.getString("amount"), it.getString("status"), it.text("reason"))
        }
        TrayDay(LocalDate.parse(getString("today")), LocalDate.parse(day.getString("date")), items("am"), items("pm"))
    }

    /** Returns how much of the dose the recorded stock could not cover */
    suspend fun markTaken(id: Long): Double = post("tray/$id/taken", JSONObject()).optDouble("shortfall", 0.0)
    suspend fun markNotTaken(id: Long, reason: String) { post("tray/$id/not-taken", JSONObject().put("reason", reason)) }
    suspend fun removeFromTray(id: Long) { post("tray/$id/remove", JSONObject()) }

    private suspend fun get(path: String) = call(path, null)
    private suspend fun post(path: String, body: JSONObject) = call(path, body)

    private suspend fun call(path: String, body: JSONObject?): JSONObject = withContext(Dispatchers.IO) {
        val http = URL("${conn.url}/api/v1/scanner/$path").openConnection() as HttpURLConnection
        try {
            http.connectTimeout = 10_000
            http.readTimeout = 20_000
            http.instanceFollowRedirects = false
            http.setRequestProperty("Authorization", "Bearer ${conn.key}")
            http.setRequestProperty("User-Agent", "MeditrakScanner")
            http.setRequestProperty("Accept", "application/json")
            if (conn.cfId.isNotEmpty()) {
                http.setRequestProperty("CF-Access-Client-Id", conn.cfId)
                http.setRequestProperty("CF-Access-Client-Secret", conn.cfSecret)
            }
            if (body != null) {
                http.requestMethod = "POST"
                http.doOutput = true
                http.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                http.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val status = http.responseCode
            val text = (if (status < 400) http.inputStream else http.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
            val json = runCatching { JSONObject(text) }.getOrNull()
            if (status in 200..299 && json != null) return@withContext json
            throw ApiException(
                explain(status, json, http.getHeaderField("CF-RAY"), conn.cfId.isNotEmpty()),
                json?.text("code"),
                offline = json == null && status >= 500,
            )
        } catch (e: IOException) {
            throw ApiException("Can't reach Meditrak. Check the Wi-Fi and try again.", offline = true)
        } finally {
            http.disconnect()
        }
    }
}

/** What to tell the person about a failed request */
internal fun explain(status: Int, json: JSONObject?, ray: String?, hasServiceToken: Boolean): String {
    // Meditrak's own errors are always {"error": "..."}. Cloudflare can answer in JSON too, with other fields.
    val error = json?.opt("error") as? String
    return when {
        status == 403 && error?.startsWith("This key cannot") == true ->
            "That key is read only. Create one with Scanner app access on your Profile page."
        status in 300..399 || status == 403 -> {
            val why = listOf("title", "message", "detail").firstNotNullOfOrNull { (json?.opt(it) as? String)?.ifBlank { null } } ?: error
            val details = listOfNotNull("code $status", why?.take(120), ray?.let { "Ray ID $it" }).joinToString(", ")
            val token = if (hasServiceToken) "The app did send a Cloudflare service token." else "The app has no Cloudflare service token."
            "The key isn't the problem: something in front of Meditrak, such as Cloudflare, blocked the app before Meditrak saw it. $token ($details)"
        }
        status == 401 && error != null -> "Meditrak did not accept the key. Create a new Scanner app key on your Profile page and connect again."
        status == 404 && (error == null || error == "Not found") -> "This Meditrak server doesn't support the scanner app yet. Update it first."
        else -> error ?: "Meditrak returned an unexpected reply ($status)."
    }
}

private fun med(j: JSONObject) = Med(
    j.getLong("id"), j.getString("name"), j.getString("label"), j.getString("form"),
    j.getDouble("strength"), j.getString("strength_unit"), j.getBoolean("stopped"),
)

private fun detail(j: JSONObject): MedDetail {
    fun slot(o: JSONObject) = PlanSlot(o.getDouble("scheduled"), o.getDouble("in_tray"), o.getBoolean("open"))
    return MedDetail(
        med(j),
        j.objects("boxes").map { Box(it.getLong("id"), it.text("lot"), it.date("expiry"), it.getDouble("remaining")) },
        j.number("free") ?: 0.0,
        j.objects("plan").map { PlanDay(LocalDate.parse(it.getString("date")), slot(it.getJSONObject("am")), slot(it.getJSONObject("pm"))) },
    )
}

private fun JSONObject.text(k: String): String? = if (isNull(k)) null else getString(k)
private fun JSONObject.number(k: String): Double? = if (isNull(k)) null else getDouble(k)
private fun JSONObject.date(k: String): LocalDate? = text(k)?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
private fun JSONObject.objects(k: String): List<JSONObject> = getJSONArray(k).let { a: JSONArray -> List(a.length()) { a.getJSONObject(it) } }
private fun JSONObject.strings(k: String): List<String> = getJSONArray(k).let { a -> List(a.length()) { a.getString(it) } }
