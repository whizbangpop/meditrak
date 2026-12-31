package uk.meditrak.scanner

import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale

private val LONG: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.UK)
private val DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE d MMM", Locale.UK)

fun LocalDate.long(): String = format(LONG)
fun LocalDate.day(): String = format(DAY)

/**
 * Expiry as printed on packs. Month and year only ("03/27", "032027") means the
 * last day of that month; "31/03/2027" and "31032027" also work. Null if unclear.
 */
fun parseExpiry(text: String): LocalDate? {
    val parts = text.trim().split(Regex("[^0-9]+")).filter { it.isNotEmpty() }
    fun year(s: String) = when (s.length) { 2 -> 2000 + s.toInt(); 4 -> s.toInt(); else -> null }
    fun month(m: String, y: String) = runCatching { YearMonth.of(year(y)!!, m.toInt()).atEndOfMonth() }.getOrNull()
    fun full(d: String, m: String, y: String) = runCatching { LocalDate.of(year(y)!!, m.toInt(), d.toInt()) }.getOrNull()
    val date = when (parts.size) {
        1 -> parts[0].let { p ->
            when (p.length) {
                4, 6 -> month(p.take(2), p.drop(2))
                8 -> full(p.take(2), p.substring(2, 4), p.drop(4))
                else -> null
            }
        }
        // Year first is the ISO order used on some packs
        2 -> if (parts[0].length == 4) month(parts[1], parts[0]) else month(parts[0], parts[1])
        3 -> if (parts[0].length == 4) full(parts[2], parts[1], parts[0]) else full(parts[0], parts[1], parts[2])
        else -> null
    }
    return date?.takeIf { it.year in 2000..2099 }
}

/** A typed amount, or null when empty or not a number above zero */
fun parseAmount(text: String): Double? =
    text.trim().replace(',', '.').toDoubleOrNull()?.takeIf { it > 0 && it.isFinite() }

fun Double.short(): String = if (this % 1.0 == 0.0) toLong().toString() else toBigDecimal().stripTrailingZeros().toPlainString()

fun countOf(n: Double, form: String): String = "${n.short()} ${if (n == 1.0) form else form + "s"}"
