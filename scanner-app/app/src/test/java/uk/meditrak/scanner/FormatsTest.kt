package uk.meditrak.scanner

import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FormatsTest {
    @Test fun expiryAsPrintedOnPacks() {
        val endOfMarch = LocalDate.of(2027, 3, 31)
        for (t in listOf("03/27", "03/2027", "0327", "032027", "03 2027", "3-27", "2027-03", "31/03/2027", "31032027", "2027-03-31"))
            assertEquals(t, endOfMarch, parseExpiry(t))
        assertEquals(LocalDate.of(2028, 2, 29), parseExpiry("02/28"))
        for (t in listOf("", "13/27", "31/02/2027", "27", "EXP", "1/2/3/4")) assertNull(t, parseExpiry(t))
    }

    @Test fun amounts() {
        assertEquals(0.5, parseAmount("0,5")!!, 0.0)
        for (t in listOf("", "0", "-1", "x", "NaN")) assertNull(t, parseAmount(t))
        assertEquals("1 tablet", countOf(1.0, "tablet"))
        assertEquals("1.5 capsules", countOf(1.5, "capsule"))
    }
}
