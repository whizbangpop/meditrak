package uk.meditrak.scanner

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.delay

// ---- Receive -------------------------------------------------------------------
@Composable
fun ReceiveScreen(model: AppModel) = Page {
    val f = model.receive
    when {
        f == null -> ScanPrompt(model, "Receive medicine", "Scan the barcode on the box you've been given.")
        f.med == null && f.newMed == null -> {
            Panel {
                Heading("New barcode")
                Muted(f.scan.code)
                if (f.scan.prescription) Notice("This looks like the barcode for a whole prescription. It changes every time, so it won't be recognised again. Scan the barcode on the medicine box instead.")
                Text("Which medicine is it?")
            }
            MainButton("Add a new medicine") { f.newMed = NewMed(model.status?.units ?: listOf("mg")) }
            if (model.status == null) OutlinedButton(onClick = model::refreshStatus, enabled = !model.busy) { Text("Load my medicines") }
            else MedList(model.status!!.meds, model::choose)
            TextButton(onClick = { model.receive = null }) { Text("Cancel") }
        }
        else -> ReceiveDetails(model, f)
    }
}

@Composable
private fun ReceiveDetails(model: AppModel, f: ReceiveForm) {
    val new = f.newMed
    Panel {
        if (new != null) {
            Heading("New medicine")
            Field("Name", new.name, { new.name = it })
            Choices(listOf("tablet" to "Tablet", "capsule" to "Capsule", "vial" to "Vial"), new.form) { new.form = it }
            Field(if (new.form == "vial") "Strength per ml" else "Strength per ${new.form}", new.strength, { new.strength = it }, number = true)
            Choices((model.status?.units ?: listOf("mg")).map { it to it }, new.unit) { new.unit = it }
            if (new.form == "vial") Field("Usual dose (${new.unit})", new.dose, { new.dose = it }, number = true)
        } else {
            Heading(f.med!!.label)
            if (f.med!!.stopped) Notice("This medicine is stopped in Meditrak. The box will be added, but it stays stopped.")
        }
        TextButton(onClick = { f.med = null; f.newMed = null }, contentPadding = PaddingValues(0.dp)) { Text("Not right? Choose another medicine") }
    }
    Panel {
        val read = parseExpiry(f.expiry)
        Field(
            "Expiry", f.expiry, { f.expiry = it }, date = true,
            hint = when { f.expiry.isBlank() -> "MM/YYYY or DD/MM/YYYY. The / is optional."; read == null -> "Not a date yet"; else -> "Use by ${read.long()}" },
        )
        Field("LOT number", f.lot, { f.lot = it }, caps = true, hint = "Also shown as BN or Batch")
        if (f.scan.expiry != null || f.scan.lot != null) Muted("Filled in from the barcode. Check it matches the box.")
        val vial = f.form == "vial"
        if (vial && new == null) Field("Strength per ml", f.concentration, { f.concentration = it }, number = true)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Field(if (vial) "ml in each vial" else "${f.form.replaceFirstChar { it.uppercase() }}s per box", f.quantity, { f.quantity = it }, Modifier.weight(1f), number = true)
            Field(if (vial) "Vials" else "Boxes", f.count, { f.count = it }, Modifier.weight(1f), number = true)
        }
    }
    MainButton("Save to Meditrak", !model.busy) { model.saveReceived() }
    TextButton(onClick = { model.receive = null }) { Text("Cancel") }
}

// ---- Refill ---------------------------------------------------------------------------
@Composable
fun RefillScreen(model: AppModel) = Page {
    val f = model.refill
    if (f == null) {
        ScanPrompt(model, "Refill the tray", "Scan the box you're filling the tray from.")
        var list by remember { mutableStateOf(false) }
        if (!list) TextButton(onClick = { list = true }) { Text("Choose from my medicines instead") }
        else MedList(model.status?.meds.orEmpty().filter { it.form != "vial" }, model::chooseRefill)
        return@Page
    }
    Panel {
        Heading(f.med.label)
        Muted("${countOf(f.detail.free, f.med.form)} in stock and not in the tray")
        if (f.detail.boxes.isEmpty()) Notice("Meditrak has no boxes in date for this medicine. Book one in on the Receive tab first.")
        for (b in f.detail.boxes) {
            val label = "LOT ${b.lot ?: "not recorded"} · ${b.expiry?.let { "expires ${it.long()}" } ?: "no expiry"} · ${b.remaining.short()} left"
            if (f.detail.boxes.size == 1) Text(label)
            else Row(Modifier.fillMaxWidth().selectable(f.box?.id == b.id, role = Role.RadioButton) { f.box = b }.heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
                RadioButton(f.box?.id == b.id, null); Spacer(Modifier.width(8.dp)); Text(label)
            }
        }
    }
    Panel {
        Text("How many each day", fontWeight = FontWeight.SemiBold)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Field("AM", f.amEach, { f.setEach(true, it) }, Modifier.weight(1f), number = true)
            Field("PM", f.pmEach, { f.setEach(false, it) }, Modifier.weight(1f), number = true)
        }
        Muted(if (f.hasSchedule) "Already filled in below from the schedule. Type here to change every ticked day." else "No schedule in Meditrak, so enter how many go in.")
        Choices(listOf(7, 14, 28).map { "$it" to "$it days" }, "${f.days}") { f.changeDays(it.toInt()) }
    }
    Panel {
        Row(Modifier.fillMaxWidth()) {
            Text("Days to fill", Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
            for (s in listOf("AM", "PM")) Text(s, Modifier.width(76.dp), fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
        }
        for (row in f.visible) DayRow(f, row)
    }
    if (f.offSchedule) Notice("Some amounts are different from the schedule in Meditrak. Check them before you fill the tray.")
    MainButton(if (f.entries.isEmpty()) "Fill the tray" else "Fill the tray with ${countOf(f.total, f.med.form)}", !model.busy) { model.saveRefill() }
    TextButton(onClick = { model.refill = null }) { Text("Cancel") }
}

@Composable
private fun DayRow(f: RefillForm, row: RefillRow) {
    val name = row.plan.date.day()
    val inTray = listOf("AM" to row.plan.am, "PM" to row.plan.pm).filter { it.second.inTray > 0 }.joinToString { "${it.first} ${it.second.inTray.short()}" }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f).clickable(enabled = row.open, role = Role.Checkbox) { f.toggle(row) }.heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Checkbox(row.on && row.open, null, Modifier.semantics { contentDescription = name }, enabled = row.open)
            Spacer(Modifier.width(8.dp))
            Column {
                Text(name)
                if (inTray.isNotEmpty()) Text("In tray: $inTray", color = LocalShades.current.due, style = MaterialTheme.typography.bodySmall)
            }
        }
        AmountCell("$name AM", row.am, row.on && row.plan.am.open) { row.am = it }
        AmountCell("$name PM", row.pm, row.on && row.plan.pm.open) { row.pm = it }
    }
}

@Composable
private fun AmountCell(name: String, value: String, enabled: Boolean, onChange: (String) -> Unit) = OutlinedTextField(
    if (enabled) value else "", onChange, Modifier.width(76.dp).padding(start = 8.dp).semantics { contentDescription = name },
    enabled = enabled, singleLine = true, textStyle = LocalTextStyle.current.copy(textAlign = TextAlign.Center),
    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
)

// ---- Tray --------------------------------------------------------------------------------
@Composable
fun TrayScreen(model: AppModel) {
    var resumed by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) { resumed++; onPauseOrDispose { } }
    LaunchedEffect(resumed) { while (true) { model.loadTray(); delay(60_000) } }
    var open by remember { mutableStateOf<TrayItem?>(null) }
    val t = model.tray

    Page {
        model.trayError?.let { Notice(it); OutlinedButton(onClick = { model.loadTray() }) { Text("Try again") } }
        if (t == null) return@Page
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { model.loadTray(t.date.minusDays(1)) }, enabled = !model.busy) { Text("‹ Back") }
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    when (t.date) { t.today -> "Today"; t.today.minusDays(1) -> "Yesterday"; t.today.plusDays(1) -> "Tomorrow"; else -> t.date.day() },
                    style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold,
                )
                Muted(t.date.long())
            }
            TextButton(onClick = { model.loadTray(t.date.plusDays(1)) }, enabled = !model.busy) { Text("Next ›") }
        }
        TraySlot("AM", model.status?.amTime, t.am) { open = it }
        TraySlot("PM", model.status?.pmTime, t.pm) { open = it }
        if (t.date != t.today) TextButton(onClick = { model.loadTray(t.today) }) { Text("Go to today") }
    }

    open?.let { item ->
        val future = t != null && t.date > t.today
        var asking by remember(item) { mutableStateOf(false) }
        AlertDialog(
            onDismissRequest = { open = null },
            title = { Text(if (asking) "Why wasn't it taken?" else "${item.name} ${item.strength}") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    fun act(block: () -> Unit) { open = null; block() }
                    if (asking) for (r in model.status?.reasons ?: listOf("Forgot", "Other"))
                        OutlinedButton(onClick = { act { model.markNotTaken(item, r) } }, Modifier.fillMaxWidth()) { Text(r) }
                    else {
                        Text("${item.amount} · ${statusText(item)}")
                        if (!future && item.status != "not_taken") MainButton("Not taken") { asking = true }
                        if (!future && item.status != "taken") OutlinedButton(onClick = { act { model.markTaken(item) } }, Modifier.fillMaxWidth()) { Text("Taken") }
                        if (item.status == "in_tray") OutlinedButton(onClick = { act { model.remove(item) } }, Modifier.fillMaxWidth()) { Text("Take out of the tray") }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { open = null }) { Text("Close") } },
        )
    }
}

private fun statusText(i: TrayItem) = when (i.status) {
    "in_tray" -> "In the tray"
    "taken" -> "Taken"
    "not_taken" -> "Not taken" + (i.reason?.let { ": ${it.lowercase()}" } ?: "")
    "partly_taken" -> "Partly taken"
    else -> "Not recorded"
}

@Composable
private fun TraySlot(name: String, time: String?, items: List<TrayItem>, onOpen: (TrayItem) -> Unit) = Panel {
    val s = LocalShades.current
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(name, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        if (items.any { it.status == "in_tray" } && time != null) Muted("Recorded at $time")
    }
    if (items.isEmpty()) Muted("Empty")
    for (i in items) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Row(Modifier.fillMaxWidth().clickable { onOpen(i) }.heightIn(min = 52.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(1f)) {
                Text("${i.name} ${i.strength}", fontWeight = FontWeight.Medium)
                Muted(i.amount)
            }
            val (fg, bg) = when (i.status) { "taken" -> s.given to s.givenBg; "in_tray" -> s.quiet to s.quietBg; else -> s.late to s.lateBg }
            Surface(color = bg, contentColor = fg, shape = MaterialTheme.shapes.small, modifier = Modifier.widthIn(max = 150.dp)) {
                Text(statusText(i), Modifier.padding(horizontal = 10.dp, vertical = 6.dp), style = MaterialTheme.typography.labelLarge)
            }
        }
    }
}
