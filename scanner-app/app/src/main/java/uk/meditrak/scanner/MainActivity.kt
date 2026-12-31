package uk.meditrak.scanner

import android.content.BroadcastReceiver
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels

class MainActivity : ComponentActivity() {
    private val model: AppModel by viewModels()
    private var receiver: BroadcastReceiver? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (model.hasScanner && savedInstanceState == null) DataWedge.setUpProfile(this)
        setContent { MeditrakTheme { App(model) } }
    }

    override fun onResume() {
        super.onResume()
        receiver = DataWedge.register(this, model::onScan)
    }

    override fun onPause() {
        receiver?.let(::unregisterReceiver)
        receiver = null
        super.onPause()
    }
}
