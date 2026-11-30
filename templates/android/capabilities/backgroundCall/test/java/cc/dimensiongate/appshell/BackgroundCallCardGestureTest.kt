package cc.dimensiongate.appshell

import org.junit.Assert.assertFalse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundCallCardGestureTest {
    @Test fun microphoneSuppressionExplainsRapidAndPendingClicksWithoutQueuingRepeatedToasts() {
        assertNull(backgroundCallMicSuppressionMessage(false, null, null, 0))
        assertEquals("Too many clicks; try again", backgroundCallMicSuppressionMessage(false, 1000, null, 1499))
        assertEquals("Too many clicks; try again", backgroundCallMicSuppressionMessage(true, 1000, null, 1499))
        assertEquals("Switching microphone; try again", backgroundCallMicSuppressionMessage(true, 1000, null, 1500))
        assertNull(backgroundCallMicSuppressionMessage(false, 1000, null, 1500))
        assertNull(backgroundCallMicSuppressionMessage(true, 3000, 1500, 3499))
        assertEquals("Switching microphone; try again", backgroundCallMicSuppressionMessage(true, 3000, 1500, 3500))
    }

    @Test fun microphoneClicksStayThrottledAfterStateAcknowledgementAndAllowRetryAtTheBoundary() {
        assertTrue(backgroundCallMicClickAllowed(false, null, 0))
        assertFalse(backgroundCallMicClickAllowed(true, 1000, 3000))
        // State acknowledgement clears pending, but another click must still wait 500ms.
        assertFalse(backgroundCallMicClickAllowed(false, 1000, 1499))
        assertTrue(backgroundCallMicClickAllowed(false, 1000, 1500))
        assertFalse(backgroundCallMicClickAllowed(false, 1500, 1999))
        assertTrue(backgroundCallMicClickAllowed(false, 1500, 2000))
    }

    @Test fun dockSideStaysCorrectForTheExpandedCardAndTheWiderHandleTouchTarget() {
        for (width in listOf(128, 44)) {
            assertTrue(backgroundCallCardLeft(0, width, 390))
            assertFalse(backgroundCallCardLeft(390 - width, width, 390))
            assertTrue(backgroundCallCardLeft((390 - width) / 2 - 1, width, 390))
            assertFalse(backgroundCallCardLeft((390 - width) / 2, width, 390))
        }
    }

    @Test fun foldsAtEitherEdgeAndUnfoldsWithoutMistakingVerticalDragsForFolds() {
        for (left in listOf(true, false)) {
            val toward = if (left) -24f else 24f
            assertTrue(backgroundCallCardCollapsed(false, left, true, toward, 0f, 24f))
            assertFalse(backgroundCallCardCollapsed(false, left, false, toward, 0f, 24f))
            assertFalse(backgroundCallCardCollapsed(false, left, true, -toward, 0f, 24f))
            assertFalse(backgroundCallCardCollapsed(false, left, true, toward, 32f, 24f))
            assertFalse(backgroundCallCardCollapsed(false, left, true, toward / 2, 0f, 24f))
            assertFalse(backgroundCallCardCollapsed(true, left, true, -toward, 0f, 24f))
            assertTrue(backgroundCallCardCollapsed(true, left, true, toward, 0f, 24f))
        }
    }
}
