package uk.meditrak.scanner

import android.content.Intent
import android.content.pm.PackageInfo
import android.os.Bundle
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureScreenRoboImage
import java.io.File
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Drives the real app, with simulated DataWedge scans, against a real Meditrak
 * server (test/scanner-app-server.js). Needs Node and `npm install` in the repo root.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w360dp-h640dp-xhdpi")
class AppTest {
    @get:Rule val ui = createEmptyComposeRule()
    private val app = ApplicationProvider.getApplicationContext<android.app.Application>()
    private lateinit var server: Process
    private lateinit var pairing: String
    private lateinit var activity: ActivityScenario<MainActivity>

    @Before fun start() {
        val root = generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, "test/scanner-app-server.js").exists() }
        server = ProcessBuilder("node", "test/scanner-app-server.js").directory(root).redirectError(ProcessBuilder.Redirect.INHERIT).start()
        val out = server.inputStream.bufferedReader()
        pairing = generateSequence { out.readLine() }.first { it.startsWith("{") }
        shadowOf(app.packageManager).installPackage(PackageInfo().apply { packageName = "com.symbol.datawedge" })
        activity = ActivityScenario.launch(MainActivity::class.java)
        // Robolectric can carry saved settings over from the previous test
        activity.onActivity { a -> ViewModelProvider(a)[AppModel::class.java].run { disconnect(); messages.clear() } }
    }

    @After fun stop() { activity.close(); server.destroy() }

    private fun scan(data: String) {
        app.sendBroadcast(Intent(DataWedge.SCAN_ACTION).putExtra(DataWedge.EXTRA_DATA, data))
        shadowOf(android.os.Looper.getMainLooper()).idle()
    }
    private fun see(text: String) = try {
        ui.waitUntil(10_000) { ui.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    } catch (e: ComposeTimeoutException) {
        shot("failed")
        throw AssertionError("Never saw \"$text\"; see build/screenshots/failed.png", e)
    }
    private fun idle() = ui.waitUntil(10_000) { ui.onAllNodes(hasProgressBarRangeInfo(androidx.compose.ui.semantics.ProgressBarRangeInfo.Indeterminate)).fetchSemanticsNodes().isEmpty() }
    private fun tap(text: String) { idle(); ui.onAllNodesWithText(text).onLast().let { n -> runCatching { n.performScrollTo() }; n.performClick() } }
    private fun type(label: String, text: String) { ui.onNodeWithText(label).performScrollTo().performTextReplacement(text) }
    @OptIn(com.github.takahirom.roborazzi.ExperimentalRoborazziApi::class)
    private fun shot(name: String) { ui.waitForIdle(); captureScreenRoboImage("build/screenshots/$name.png") }
    private fun connect() { scan(pairing); see("isn't encrypted"); tap("Connect anyway"); see("Receive medicine"); idle() }

    /** What Meditrak itself now holds */
    private fun meditrak(path: String): JSONObject {
        val j = JSONObject(pairing)
        val c = java.net.URL("${j.getString("meditrak")}/api/v1/scanner/$path").openConnection()
        c.setRequestProperty("Authorization", "Bearer ${j.getString("key")}")
        return JSONObject(c.getInputStream().bufferedReader().readText())
    }

    @Test fun saysWhoRefusedARequest() {
        val key = explain(403, JSONObject("""{"error":"This key cannot scanner write."}"""), null, false)
        assertTrue(key, key.contains("read only"))
        val blocked = explain(403, JSONObject("""{"title":"Error 1010: Access denied","status":403}"""), "abc-LHR", false)
        assertTrue(blocked, blocked.contains("key isn't the problem") && blocked.contains("1010") && blocked.contains("abc-LHR") && !blocked.contains("read only"))
        assertTrue(explain(302, null, null, true).contains("did send"))
    }

    @Test fun setsUpDataWedge() {
        val api = "com.symbol.datawedge.api."
        val sent = shadowOf(app).broadcastIntents.filter { it.action == api + "ACTION" }
        val configs = sent.mapNotNull { it.getBundleExtra(api + "SET_CONFIG") }
        fun params(name: String): Bundle = configs.map { it.getBundle("PLUGIN_CONFIG")!! }.first { it.getString("PLUGIN_NAME") == name }.getBundle("PARAM_LIST")!!
        assertEquals(DataWedge.SCAN_ACTION, params("INTENT").getString("intent_action"))
        assertEquals("2", params("INTENT").getString("intent_delivery"))
        assertEquals("false", params("KEYSTROKE").getString("keystroke_output_enabled"))
        assertEquals("true", params("BARCODE").getString("decoder_code93")) // off by default in DataWedge
        assertTrue(configs.any { it.containsKey("APP_LIST") })
        shot("1-connect")
    }

    @Test fun receivesKnownAndNewBarcodes() {
        connect()
        // Known: a GS1 DataMatrix matches the EAN-13 already assigned, and fills in expiry and LOT
        scan("010501234567890017290300" + "10XY77\u001d21SERIAL")
        see("Ramipril 5 mg")
        see("Use by 31 Mar 2029")
        ui.onNodeWithText("XY77").assertExists()
        ui.onNodeWithText("28").assertExists() // pack size remembered
        shot("2-receive-known")
        tap("Save to Meditrak"); see("1 box added")

        // New: choose "add a new medicine", then enter expiry and LOT
        scan("4006381333931"); see("New barcode"); shot("3-receive-new")
        tap("Add a new medicine")
        type("Name", "Sertraline"); type("Strength per tablet", "50")
        type("Tablets per box", "28")
        tap("Save to Meditrak"); see("no expiry date or LOT number"); shot("4-missing-details"); tap("Cancel")
        ui.onAllNodesWithText("Sertraline").onFirst().assertExists()
        type("Expiry", "11/2028"); see("Use by 30 Nov 2028"); type("LOT number", "S9")
        shot("5-new-medicine")
        tap("Save to Meditrak"); see("Receive medicine"); idle()

        val meds = meditrak("status").getJSONArray("medications")
        val new = (0 until meds.length()).map { meds.getJSONObject(it) }.first { it.getString("name") == "Sertraline" }
        val box = meditrak("medications/${new.getLong("id")}").getJSONArray("boxes").getJSONObject(0)
        assertEquals("S9", box.getString("lot"))
        assertEquals("2028-11-30", box.getString("expiry"))

        // The barcode is recognised from now on
        scan("4006381333931"); see("Sertraline 50 mg")
    }

    @Test fun refillsTheTray() {
        connect()
        tap("Refill tray"); see("Scan the box you're filling")
        scan("5012345678900"); see("LOT RA100")
        shot("6-refill")
        ui.onAllNodes(hasSetTextAction() and hasText("1")).assertCountEquals(7) // from the schedule: one each morning
        tap("Fill the tray with 7 tablets"); see("added to the tray"); idle()
        val days = meditrak("tray?days=8").getJSONArray("days")
        fun ramipril(i: Int) = days.getJSONObject(i).getJSONArray("am").toString().contains("Ramipril")
        assertTrue((0..6).all(::ramipril)); assertTrue(!ramipril(7))

        scan("5012345678900"); see("In tray: AM 1") // doesn't offer to fill the same days twice
        tap("Cancel")
        scan("999"); see("isn't linked to a medicine yet"); tap("Book it in"); see("New barcode")
    }

    @Test fun marksDosesNotTaken() {
        connect()
        tap("Tray"); see("Today"); see("In the tray"); shot("7-tray")
        tap("‹ Back"); see("Yesterday"); see("Taken") // recorded automatically
        idle()
        ui.onAllNodesWithText("Metformin 500 mg").onFirst().performClick(); see("Not taken"); shot("8-dose")
        tap("Not taken"); see("Why wasn't it taken?"); tap("Forgot"); see("Not taken: forgot"); idle(); shot("9-not-taken")
        val today = java.time.LocalDate.parse(meditrak("status").getString("today"))
        val day = meditrak("tray?days=1&from=${today.minusDays(1)}").getJSONArray("days").getJSONObject(0)
        assertEquals("not_taken", day.getJSONArray("am").getJSONObject(0).getString("status"))
        assertEquals("taken", day.getJSONArray("pm").getJSONObject(0).getString("status"))

        tap("Settings"); see("Tray times"); type("AM", "09:30"); shot("10-settings"); tap("Save times"); idle()
        assertEquals("09:30", meditrak("status").getString("tray_am_time"))
    }
}
