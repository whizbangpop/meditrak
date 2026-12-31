package uk.meditrak.scanner

import android.app.Application
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

enum class Tab { RECEIVE, REFILL, TRAY }

/** A question the person must answer before a save goes ahead */
class Question(val text: String, val yes: String, val onYes: () -> Unit)

class NewMed(units: List<String>) {
    var name by mutableStateOf("")
    var form by mutableStateOf("tablet")
    var strength by mutableStateOf("")
    var unit by mutableStateOf(units.firstOrNull() ?: "mg")
    var dose by mutableStateOf("") // vials only; otherwise one tablet/capsule
}

class ReceiveForm(val barcode: String, val scan: Lookup) {
    val requestId: String = UUID.randomUUID().toString()
    var med by mutableStateOf(scan.detail?.med)
    var newMed by mutableStateOf<NewMed?>(null)
    var expiry by mutableStateOf(scan.expiry?.let { "%02d/%02d/%d".format(it.dayOfMonth, it.monthValue, it.year) } ?: "")
    var lot by mutableStateOf(scan.lot ?: "")
    var quantity by mutableStateOf(scan.packQuantity?.short() ?: "") // tablets, or ml for vials
    var concentration by mutableStateOf(scan.detail?.med?.strength?.short() ?: "")
    var count by mutableStateOf("1")
    val form get() = med?.form ?: newMed?.form ?: "tablet"
}

class RefillRow(val plan: PlanDay) {
    /** Start with what the schedule needs and the tray doesn't have yet */
    private fun start(s: PlanSlot) = if (s.open && s.inTray == 0.0 && s.scheduled > 0) s.scheduled.short() else ""
    var am by mutableStateOf(start(plan.am))
    var pm by mutableStateOf(start(plan.pm))
    var on by mutableStateOf(am.isNotEmpty() || pm.isNotEmpty())
    val open get() = plan.am.open || plan.pm.open
}

class RefillForm(val detail: MedDetail, lot: String?) {
    val requestId: String = UUID.randomUUID().toString()
    val med = detail.med
    private val rows = detail.plan.map(::RefillRow)
    var days by mutableIntStateOf(7)
    val visible get() = rows.take(days)
    var box by mutableStateOf((detail.boxes.firstOrNull { lot != null && it.lot.equals(lot, ignoreCase = true) } ?: detail.boxes.firstOrNull()))
    var amEach by mutableStateOf("")
    var pmEach by mutableStateOf("")
    val hasSchedule = detail.plan.any { it.am.scheduled > 0 || it.pm.scheduled > 0 }

    init { if (!hasSchedule) visible.forEach { it.on = it.open && it.plan.am.inTray + it.plan.pm.inTray == 0.0 } }

    fun setEach(am: Boolean, text: String) {
        if (am) amEach = text else pmEach = text
        visible.filter { it.on }.forEach { fillFromEach(it, am) }
    }

    private fun fillFromEach(row: RefillRow, am: Boolean) {
        if (am && row.plan.am.open) row.am = amEach
        if (!am && row.plan.pm.open) row.pm = pmEach
    }

    fun toggle(row: RefillRow) {
        row.on = !row.on
        if (row.on && row.am.isEmpty() && row.pm.isEmpty()) { fillFromEach(row, true); fillFromEach(row, false) }
    }

    fun changeDays(n: Int) {
        val added = rows.take(n).drop(days)
        days = n
        if (!hasSchedule) added.forEach {
            it.on = it.open && it.plan.am.inTray + it.plan.pm.inTray == 0.0
            if (it.on) { fillFromEach(it, true); fillFromEach(it, false) }
        }
    }

    class Entry(val day: PlanDay, val slot: String, val text: String, val planned: PlanSlot)

    val entries: List<Entry> get() = visible.filter { it.on }.flatMap {
        listOf(Entry(it.plan, "am", it.am, it.plan.am), Entry(it.plan, "pm", it.pm, it.plan.pm))
    }.filter { it.planned.open && it.text.isNotBlank() }
    val total get() = entries.sumOf { parseAmount(it.text) ?: 0.0 }
    val offSchedule get() = hasSchedule && entries.any { parseAmount(it.text) != it.planned.scheduled }
}

class AppModel(app: Application) : AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("connection", Context.MODE_PRIVATE)
    private var api: Api? = null

    val hasScanner = DataWedge.isAvailable(app)
    var connection by mutableStateOf(loadConnection()); private set
    var status by mutableStateOf<Status?>(null); private set
    var tab by mutableStateOf(Tab.RECEIVE)
    var settingsOpen by mutableStateOf(false)
    private val queue = Mutex()
    private var waiting by mutableIntStateOf(0)
    val busy get() = waiting > 0
    var question by mutableStateOf<Question?>(null)
    val messages = mutableStateListOf<String>()
    var receive by mutableStateOf<ReceiveForm?>(null)
    var refill by mutableStateOf<RefillForm?>(null)
    var tray by mutableStateOf<TrayDay?>(null); private set
    var trayError by mutableStateOf<String?>(null); private set

    init {
        api = connection?.let(::Api)
        refreshStatus()
    }

    private fun loadConnection() = prefs.getString("key", null)?.let {
        Connection(prefs.getString("url", "")!!, it, prefs.getString("cfId", "")!!, prefs.getString("cfSecret", "")!!)
    }

    fun say(text: String) { messages += text }

    /** Runs requests one after another, never dropping one; problems are shown rather than thrown */
    private fun run(onError: (ApiException) -> Unit = { say(it.message!!) }, block: suspend (Api) -> Unit) {
        val a = api ?: return
        waiting++
        viewModelScope.launch {
            var error: ApiException? = null
            try {
                queue.withLock { block(a) }
            } catch (e: ApiException) {
                error = e
            } catch (e: JSONException) {
                error = ApiException("Meditrak sent a reply this app doesn't understand. Update the app or the server.")
            } finally {
                waiting--
            }
            error?.let(onError)
        }
    }

    // ---- Connecting ------------------------------------------------------
    fun connect(c: Connection?) {
        if (c == null) return say("That doesn't look right. Check the address and key.")
        if (busy) return
        val go = {
            api = Api(c)
            run(onError = { api = null; say(it.message!!) }) { a ->
                status = a.status()
                prefs.edit().putString("url", c.url).putString("key", c.key).putString("cfId", c.cfId).putString("cfSecret", c.cfSecret).apply()
                connection = c
                tab = Tab.RECEIVE
                say("Connected to ${status!!.person}'s Meditrak.")
            }
        }
        if (c.insecure) question = Question(
            "This address isn't encrypted (http). Anyone on the same network could read your medicines and key. Only use it on a network you trust.",
            "Connect anyway", go,
        ) else go()
    }

    fun disconnect() {
        prefs.edit().clear().apply()
        api = null; connection = null; status = null; receive = null; refill = null; tray = null
        settingsOpen = false
    }

    fun refreshStatus() = run { status = it.status() }

    fun saveTimes(am: String, pm: String) = run {
        it.saveTimes(am, pm)
        status = it.status()
        settingsOpen = false
        say("Tray times saved.")
    }

    // ---- Scanning ----------------------------------------------------------
    fun onScan(raw: String) {
        if (question != null) return
        if (busy) return say("Still working. Scan again in a moment.")
        if (connection == null) {
            val c = Connection.fromPairingCode(raw) ?: return say("That isn't a Meditrak connection code. Create one on your Profile page.")
            return connect(c)
        }
        if (raw.trimStart().startsWith("{") && Connection.fromPairingCode(raw) != null) return say("This scanner is already connected.")
        if (settingsOpen) return
        if (tab == Tab.RECEIVE) scanReceived(raw) else scanRefill(raw)
    }

    private fun scanReceived(raw: String) {
        val open = receive
        run {
            val found = it.lookup(raw)
            when {
                open == null -> receive = ReceiveForm(raw, found)
                open.scan.code == found.code -> { // the pack's other barcode: use what it adds
                    val fresh = ReceiveForm(raw, found)
                    if (open.expiry.isBlank()) open.expiry = fresh.expiry
                    if (open.lot.isBlank()) open.lot = fresh.lot
                }
                else -> say("Save or cancel this box before scanning another.")
            }
        }
    }

    private fun scanRefill(raw: String) {
        if (tab == Tab.REFILL && refill != null) return say("Fill or cancel this medicine before scanning another.")
        run {
            val found = it.lookup(raw)
            tab = Tab.REFILL
            if (found.detail != null) startRefill(found.detail, found.lot)
            else question = Question("This barcode isn't linked to a medicine yet. Book the box in first?", "Book it in") {
                tab = Tab.RECEIVE
                if (receive == null) receive = ReceiveForm(raw, found) else say("Save or cancel the box you started, then scan again.")
            }
        }
    }

    // ---- Receiving -----------------------------------------------------------
    fun choose(med: Med) {
        val f = receive ?: return
        f.med = med; f.newMed = null
        f.concentration = med.strength.short()
        if (f.scan.detail?.med?.id != med.id) f.quantity = ""
    }

    fun saveReceived(reassign: Boolean = false, incompleteOk: Boolean = false) {
        val f = receive ?: return
        val vial = f.form == "vial"
        val expiry = parseExpiry(f.expiry)
        val quantity = parseAmount(f.quantity)
        val count = f.count.trim().toIntOrNull()
        val concentration = if (f.newMed != null) f.newMed!!.strength else f.concentration
        when {
            f.expiry.isNotBlank() && expiry == null -> return say("Enter the expiry as MM/YYYY or DD/MM/YYYY.")
            quantity == null || (!vial && quantity % 1.0 != 0.0) -> return say(if (vial) "Enter the volume in ml." else "Enter how many ${f.form}s are in the box.")
            count == null || count !in 1..50 -> return say("Number of boxes must be 1 to 50.")
            vial && parseAmount(concentration) == null -> return say("Enter the strength per ml.")
        }
        f.newMed?.let {
            when {
                it.name.isBlank() -> return say("Enter the medicine's name.")
                parseAmount(it.strength) == null -> return say("Enter the strength.")
                vial && parseAmount(it.dose) == null -> return say("Enter the usual dose.")
            }
        }
        if (!incompleteOk) {
            val missing = listOfNotNull("expiry date".takeIf { expiry == null }, "LOT number".takeIf { f.lot.isBlank() })
            val problem = when {
                expiry != null && expiry < LocalDate.now() -> "This box expired on ${expiry.long()}. Meditrak won't use expired stock."
                missing.isNotEmpty() -> "There's no ${missing.joinToString(" or ")}."
                else -> null
            }
            if (problem != null) {
                question = Question("$problem Save it anyway?", "Save anyway") { saveReceived(reassign, true) }
                return
            }
        }
        val body = JSONObject().put("request_id", f.requestId).put("barcode", f.barcode)
            .put("lot", f.lot.trim()).put("expiry_date", expiry?.toString() ?: "").put("count", count)
        if (vial) body.put("volume_ml", quantity).put("concentration", parseAmount(concentration)) else body.put("quantity", quantity)
        if (reassign) body.put("reassign", true)
        val new = f.newMed
        if (new != null) body.put("new_medication", JSONObject().put("name", new.name.trim()).put("form", new.form)
            .put("strength", parseAmount(new.strength)).put("strength_unit", new.unit).apply { if (vial) put("default_dose", parseAmount(new.dose)) })
        else body.put("medication_id", f.med!!.id)

        run(onError = { e ->
            when (e.code) {
                "barcode_taken" -> question = Question(e.message!!, "Move barcode") { saveReceived(true, true) }
                "already_saved" -> { receive = null; say(e.message!!) }
                else -> say(if (e.offline) "No reply from Meditrak. Press Save again: it won't be added twice." else e.message!!)
            }
        }) {
            val r = it.received(body)
            receive = null
            val what = if (f.form == "vial") "vial" else "box"
            say("$count ${if (count == 1) what else if (what == "box") "boxes" else "vials"} added to ${r.getJSONObject("medication").getString("label")}.")
            if (r.getBoolean("created")) say("New medicine added. Set its schedule on the Meditrak website.")
            status = it.status()
        }
    }

    // ---- Refilling the tray ------------------------------------------------------
    fun chooseRefill(med: Med) = run { startRefill(it.medication(med.id), null) }

    private fun startRefill(d: MedDetail, lot: String?) {
        when {
            d.med.form == "vial" -> say("${d.med.name} comes in vials, which can't go in the tray.")
            d.med.stopped -> say("${d.med.name} is stopped in Meditrak. Restart it there first.")
            else -> refill = RefillForm(d, lot)
        }
    }

    fun saveRefill(replace: Boolean = false, allowShort: Boolean = false) {
        val f = refill ?: return
        val entries = f.entries
        if (entries.isEmpty()) return say("Tick at least one day and enter how many go in.")
        entries.firstOrNull { parseAmount(it.text) == null }?.let {
            return say("Check the ${it.slot.uppercase()} amount for ${it.day.date.day()}.")
        }
        val list = JSONArray()
        for (e in entries) list.put(JSONObject().put("date", e.day.date.toString()).put("slot", e.slot).put("units", parseAmount(e.text)))
        val body = JSONObject().put("request_id", f.requestId).put("medication_id", f.med.id).put("entries", list)
            .put("stock_item_id", f.box?.id ?: JSONObject.NULL).put("replace", replace).put("allow_short", allowShort)
        run(onError = { e ->
            when (e.code) {
                "already_filled" -> question = Question(e.message!!, "Replace") { saveRefill(true, allowShort) }
                "short_stock" -> question = Question(e.message!!, "Fill anyway") { saveRefill(replace, true) }
                "already_saved" -> { refill = null; tab = Tab.TRAY; say("The tray was already filled. Check it here.") }
                else -> say(if (e.offline) "No reply from Meditrak. Press Fill again: it won't be added twice." else e.message!!)
            }
        }) {
            it.fillTray(body)
            say("${countOf(f.total, f.med.form)} of ${f.med.name} added to the tray.")
            refill = null
        }
    }

    // ---- Tray -------------------------------------------------------------------------
    fun loadTray(date: LocalDate? = tray?.date) = run(onError = { trayError = it.message }) {
        tray = it.tray(date)
        trayError = null
    }

    private fun change(block: suspend (Api) -> Unit) = run {
        block(it)
        tray = it.tray(tray?.date)
    }

    fun markTaken(item: TrayItem) = change {
        val short = it.markTaken(item.id)
        say(if (short > 0) "${item.name} recorded, but there wasn't enough in stock to cover it. Check the count in Meditrak." else "${item.name} recorded as taken.")
    }
    fun markNotTaken(item: TrayItem, reason: String) = change { it.markNotTaken(item.id, reason); say("${item.name} recorded as not taken.") }
    fun remove(item: TrayItem) = change { it.removeFromTray(item.id); say("${item.name} taken out of the tray.") }
}
