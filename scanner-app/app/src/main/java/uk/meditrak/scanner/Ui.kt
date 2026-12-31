package uk.meditrak.scanner

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp

// Meditrak's own colours (public/css/app.css)
class Shades(val band: Color, val onBand: Color, val given: Color, val givenBg: Color, val late: Color, val lateBg: Color, val quiet: Color, val quietBg: Color, val due: Color)

private val lightShades = Shades(Color(0xFF1F3A47), Color(0xFFEAF2F5), Color(0xFF17703C), Color(0xFFE2F3E8), Color(0xFFB02E25), Color(0xFFFDE5E2), Color(0xFF55636D), Color(0xFFE4E9EC), Color(0xFF8A5200))
private val darkShades = Shades(Color(0xFF0B2A35), Color(0xFFD9E8EE), Color(0xFF5FCF8A), Color(0xFF163526), Color(0xFFFF7B6E), Color(0xFF3E1B18), Color(0xFF9AA7B0), Color(0xFF22303A), Color(0xFFF0B247))
val LocalShades = staticCompositionLocalOf { lightShades }

@Composable
fun MeditrakTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val colors = if (dark) darkColorScheme(
        primary = Color(0xFF3BB39F), onPrimary = Color(0xFF06211C), background = Color(0xFF0F171C), onBackground = Color(0xFFE3EBEF),
        surface = Color(0xFF16222A), onSurface = Color(0xFFE3EBEF), onSurfaceVariant = Color(0xFF93A4AE), outline = Color(0xFF6B7F8A),
        outlineVariant = Color(0xFF2A3A44), surfaceContainerHigh = Color(0xFF1B2932), surfaceContainer = Color(0xFF16222A),
        secondaryContainer = Color(0xFF1F4A44), onSecondaryContainer = Color(0xFFE3EBEF),
    ) else lightColorScheme(
        primary = Color(0xFF1C7A6C), onPrimary = Color.White, background = Color(0xFFEEF1F3), onBackground = Color(0xFF17232B),
        surface = Color.White, onSurface = Color(0xFF17232B), onSurfaceVariant = Color(0xFF52616B), outline = Color(0xFF7A8A94),
        outlineVariant = Color(0xFFD4DCE1), surfaceContainerHigh = Color.White, surfaceContainer = Color.White,
        secondaryContainer = Color(0xFFCFE7E2), onSecondaryContainer = Color(0xFF17232B),
    )
    CompositionLocalProvider(LocalShades provides if (dark) darkShades else lightShades) {
        MaterialTheme(colorScheme = colors, content = content)
    }
}

@Composable
fun App(model: AppModel) {
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(Unit) {
        snapshotFlow { model.messages.firstOrNull() }.collect { text ->
            if (text != null) {
                snackbar.showSnackbar(text, withDismissAction = true, duration = when { text.length > 120 -> SnackbarDuration.Indefinite; text.length > 60 -> SnackbarDuration.Long; else -> SnackbarDuration.Short })
                model.messages.removeAt(0)
            }
        }
    }
    val shades = LocalShades.current
    val connected = model.connection != null
    BackHandler(enabled = connected && (model.settingsOpen || (model.tab == Tab.RECEIVE && model.receive != null) || (model.tab == Tab.REFILL && model.refill != null))) {
        when {
            model.settingsOpen -> model.settingsOpen = false
            model.tab == Tab.RECEIVE -> model.receive = null
            else -> model.refill = null
        }
    }

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            Column(Modifier.background(shades.band).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
                Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (model.settingsOpen) "Settings" else "Meditrak Scanner",
                        color = shades.onBand, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f),
                    )
                    if (connected) TextButton(onClick = { model.settingsOpen = !model.settingsOpen }) {
                        Text(if (model.settingsOpen) "Close" else "Settings", color = shades.onBand)
                    }
                }
                if (model.busy) LinearProgressIndicator(Modifier.fillMaxWidth().height(3.dp)) else Spacer(Modifier.height(3.dp))
            }
        },
        bottomBar = {
            if (connected && !model.settingsOpen) Surface(shadowElevation = 6.dp) {
                TabRow(model.tab.ordinal, Modifier.windowInsetsPadding(WindowInsets.navigationBars)) {
                    for ((tab, label) in listOf(Tab.RECEIVE to "Receive", Tab.REFILL to "Refill tray", Tab.TRAY to "Tray"))
                        Tab(selected = model.tab == tab, onClick = { model.tab = tab }, text = { Text(label, fontWeight = FontWeight.SemiBold) }, modifier = Modifier.height(56.dp))
                }
            }
        },
    ) { pad ->
        Column(Modifier.padding(pad).consumeWindowInsets(pad).imePadding().fillMaxSize()) {
            Box(Modifier.weight(1f)) {
                when {
                    !connected -> ConnectScreen(model)
                    model.settingsOpen -> SettingsScreen(model)
                    model.tab == Tab.RECEIVE -> ReceiveScreen(model)
                    model.tab == Tab.REFILL -> RefillScreen(model)
                    else -> TrayScreen(model)
                }
            }
            // Below the page rather than over it, so messages never cover a button
            SnackbarHost(snackbar)
        }
    }

    model.question?.let { q ->
        AlertDialog(
            onDismissRequest = { model.question = null },
            text = { Text(q.text, style = MaterialTheme.typography.bodyLarge) },
            confirmButton = { Button(onClick = { model.question = null; q.onYes() }) { Text(q.yes) } },
            dismissButton = { TextButton(onClick = { model.question = null }) { Text("Cancel") } },
        )
    }
}

// ---- Shared pieces -----------------------------------------------------------
@Composable
fun Page(content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)

@Composable
fun Panel(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) =
    Surface(modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
    }

@Composable
fun Heading(text: String) = Text(text, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)

@Composable
fun Muted(text: String, modifier: Modifier = Modifier) = Text(text, modifier, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)

@Composable
fun Notice(text: String) {
    val s = LocalShades.current
    Surface(color = s.lateBg, contentColor = s.late, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth()) {
        Text(text, Modifier.padding(12.dp), style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
fun Field(
    label: String, value: String, onChange: (String) -> Unit, modifier: Modifier = Modifier.fillMaxWidth(),
    number: Boolean = false, date: Boolean = false, caps: Boolean = false, secret: Boolean = false, hint: String? = null,
) = OutlinedTextField(
    value, onChange, modifier, label = { Text(label, maxLines = 1) }, singleLine = true,
    supportingText = hint?.let { { Text(it) } },
    visualTransformation = if (secret) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
    keyboardOptions = KeyboardOptions(
        keyboardType = when { secret -> KeyboardType.Password; number -> KeyboardType.Decimal; date -> KeyboardType.Phone; else -> KeyboardType.Text },
        capitalization = if (caps) KeyboardCapitalization.Characters else KeyboardCapitalization.None,
        autoCorrectEnabled = false,
    ),
)

@Composable
fun MainButton(text: String, enabled: Boolean = true, onClick: () -> Unit) =
    Button(onClick, Modifier.fillMaxWidth().heightIn(min = 52.dp), enabled = enabled, shape = MaterialTheme.shapes.medium) { Text(text, style = MaterialTheme.typography.titleMedium) }

@Composable
fun Choices(options: List<Pair<String, String>>, selected: String, onSelect: (String) -> Unit) =
    @OptIn(ExperimentalLayoutApi::class) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for ((value, label) in options) FilterChip(selected == value, { onSelect(value) }, { Text(label) })
    }

/** What to scan, a button for the scanner, and typing for damaged barcodes */
@Composable
fun ScanPrompt(model: AppModel, title: String, text: String, typed: Boolean = true) {
    val context = LocalContext.current
    Panel {
        Heading(title)
        Text(text)
        if (model.hasScanner) MainButton("Scan") { DataWedge.toggleScan(context) }
        else Notice("Zebra's DataWedge scanning service wasn't found on this device, so the scanner can't be used. You can still type barcodes.")
        if (typed) {
            var code by remember { mutableStateOf("") }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Field("Or type the barcode", code, { code = it }, Modifier.weight(1f))
                OutlinedButton(onClick = { val c = code; code = ""; model.onScan(c) }, enabled = code.isNotBlank() && !model.busy) { Text("Go") }
            }
        }
    }
}

@Composable
fun MedList(meds: List<Med>, onPick: (Med) -> Unit) {
    var search by remember { mutableStateOf("") }
    if (meds.size > 6) Field("Search", search, { search = it })
    val shown = meds.filter { it.label.contains(search.trim(), ignoreCase = true) }
    for (m in shown) OutlinedButton(onClick = { onPick(m) }, Modifier.fillMaxWidth().heightIn(min = 50.dp), shape = MaterialTheme.shapes.medium) {
        Text(m.label, Modifier.weight(1f)); Text(m.form, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    if (shown.isEmpty()) Muted(if (meds.isEmpty()) "No medicines in Meditrak yet." else "Nothing matches.")
}

// ---- Connect and settings ---------------------------------------------------------
@Composable
fun ConnectScreen(model: AppModel) = Page {
    ScanPrompt(
        model, "Connect to Meditrak",
        "On a computer or phone, open Meditrak, go to Profile, then API keys. Create a key with Scanner app access, then scan the QR code it shows.",
        typed = false,
    )
    var manual by remember { mutableStateOf(false) }
    if (!manual) TextButton(onClick = { manual = true }) { Text("Type the details instead") }
    else Panel {
        var url by remember { mutableStateOf("") }
        var key by remember { mutableStateOf("") }
        var cfId by remember { mutableStateOf("") }
        var cfSecret by remember { mutableStateOf("") }
        Field("Meditrak address", url, { url = it }, hint = "e.g. meditrak.example.com")
        Field("Key", key, { key = it }, secret = true, hint = "Starts with mtk_")
        Muted("Only if Meditrak is behind Cloudflare Access:")
        Field("Service token client ID", cfId, { cfId = it })
        Field("Service token secret", cfSecret, { cfSecret = it }, secret = true)
        MainButton("Connect", !model.busy) { model.connect(Connection.of(url, key, cfId, cfSecret)) }
    }
}

@Composable
fun SettingsScreen(model: AppModel) = Page {
    val status = model.status
    Panel {
        Heading("Tray times")
        Text("Tablets in the tray are recorded as taken at these times, unless you mark them as not taken. If a dose is scheduled later than this, Meditrak waits until then.")
        if (status == null) OutlinedButton(onClick = model::refreshStatus, enabled = !model.busy) { Text("Load settings") }
        else {
            var am by remember(status) { mutableStateOf(status.amTime) }
            var pm by remember(status) { mutableStateOf(status.pmTime) }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Field("AM", am, { am = it }, Modifier.weight(1f), hint = "00:00–11:59")
                Field("PM", pm, { pm = it }, Modifier.weight(1f), hint = "12:00–23:59")
            }
            MainButton("Save times", !model.busy) { model.saveTimes(am.trim(), pm.trim()) }
        }
    }
    Panel {
        Heading("Connection")
        Text(listOfNotNull(status?.person, model.connection?.url).joinToString("\n"))
        OutlinedButton(onClick = {
            model.question = Question("Disconnect this scanner? Nothing in Meditrak is deleted. To cut off the key as well, revoke it on your Profile page.", "Disconnect", model::disconnect)
        }) { Text("Disconnect") }
    }
}
