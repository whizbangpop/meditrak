package uk.meditrak.scanner

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Bundle
import androidx.core.content.ContextCompat

/**
 * Zebra's DataWedge service owns the scanner. On start the app creates its own
 * DataWedge profile, which sends each scan to this app as a broadcast instead
 * of typing it, so nothing has to be set up by hand on the device.
 */
object DataWedge {
    const val SCAN_ACTION = "uk.meditrak.scanner.SCAN"
    const val EXTRA_DATA = "com.symbol.datawedge.data_string"
    private const val PACKAGE = "com.symbol.datawedge"
    private const val API = "com.symbol.datawedge.api."
    private const val PROFILE = "Meditrak Scanner"

    fun isAvailable(context: Context): Boolean =
        runCatching { context.packageManager.getPackageInfo(PACKAGE, 0) }.isSuccess

    fun setUpProfile(context: Context) {
        send(context) { putExtra(API + "CREATE_PROFILE", PROFILE) } // no-op when it exists
        // One plug-in per call: older DataWedge versions accept only that
        setPlugin(context, "BARCODE", appList = true) {
            putString("scanner_selection", "auto")
            putString("scanner_input_enabled", "true")
            for (d in listOf("datamatrix", "qrcode", "ean13", "ean8", "upca", "code128", "code39", "code93"))
                putString("decoder_$d", "true")
        }
        setPlugin(context, "INTENT") {
            putString("intent_output_enabled", "true")
            putString("intent_action", SCAN_ACTION)
            putString("intent_delivery", "2") // broadcast
        }
        setPlugin(context, "KEYSTROKE") { putString("keystroke_output_enabled", "false") }
    }

    /** Start or stop the scan beam from the screen, like the trigger button */
    fun toggleScan(context: Context) =
        send(context) { putExtra(API + "SOFT_SCAN_TRIGGER", "TOGGLE_SCANNING") }

    fun register(context: Context, onScan: (String) -> Unit): BroadcastReceiver {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                intent.getStringExtra(EXTRA_DATA)?.takeIf { it.isNotBlank() }?.let(onScan)
            }
        }
        // Exported because the broadcast comes from DataWedge, a different app
        val filter = IntentFilter(SCAN_ACTION).apply { addCategory(Intent.CATEGORY_DEFAULT) }
        ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_EXPORTED)
        return receiver
    }

    private fun setPlugin(context: Context, name: String, appList: Boolean = false, params: Bundle.() -> Unit) {
        val plugin = Bundle().apply {
            putString("PLUGIN_NAME", name)
            putString("RESET_CONFIG", "true")
            putBundle("PARAM_LIST", Bundle().apply(params))
        }
        val config = Bundle().apply {
            putString("PROFILE_NAME", PROFILE)
            putString("PROFILE_ENABLED", "true")
            putString("CONFIG_MODE", "UPDATE")
            putBundle("PLUGIN_CONFIG", plugin)
            if (appList) {
                val app = Bundle().apply {
                    putString("PACKAGE_NAME", context.packageName)
                    putStringArray("ACTIVITY_LIST", arrayOf("*"))
                }
                putParcelableArray("APP_LIST", arrayOf(app))
            }
        }
        send(context) { putExtra(API + "SET_CONFIG", config) }
    }

    private fun send(context: Context, extras: Intent.() -> Unit) =
        context.sendBroadcast(Intent(API + "ACTION").setPackage(PACKAGE).apply(extras))
}
