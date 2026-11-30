package cc.dimensiongate.appshell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundCallPolicyTest {
    @Test fun rejectsTwiceThenUsesSettingsAndResetsOnGrant() {
        var denials = 0
        assertEquals("prompt", BackgroundCallPolicy.status(false, denials))
        denials = BackgroundCallPolicy.returned(false, denials)
        assertEquals(1, denials)
        assertEquals("prompt", BackgroundCallPolicy.status(false, denials))
        denials = BackgroundCallPolicy.returned(false, denials)
        assertEquals(2, denials)
        assertEquals("denied", BackgroundCallPolicy.status(false, denials))
        assertEquals(2, BackgroundCallPolicy.returned(false, denials))
        denials = BackgroundCallPolicy.returned(true, denials)
        assertEquals(0, denials)
        assertEquals("granted", BackgroundCallPolicy.status(true, denials))
        assertEquals("prompt", BackgroundCallPolicy.status(false, denials))
    }
    @Test fun microphoneServiceRequiresConsentAndCannotFirstActivateInBackground() {
        assertFalse(BackgroundCallPolicy.microphoneForeground(false, false, false))
        assertTrue(BackgroundCallPolicy.microphoneForeground(true, false, false))
        assertFalse(BackgroundCallPolicy.microphoneForeground(true, true, false))
        assertTrue(BackgroundCallPolicy.microphoneForeground(true, true, true))
        assertFalse(BackgroundCallPolicy.microphoneForeground(false, true, true))
    }
    @Test fun startingStoppingAndFailedServicesCannotAcknowledgeNewState() {
        assertFalse(BackgroundCallPolicy.canAcceptState(false, false, null))
        assertTrue(BackgroundCallPolicy.canAcceptState(false, true, null))
        assertFalse(BackgroundCallPolicy.canAcceptState(true, true, null))
        assertFalse(BackgroundCallPolicy.canAcceptState(true, false, "stop timeout"))
        assertFalse(BackgroundCallPolicy.canAcceptState(false, true, "window update failed"))
        assertTrue(BackgroundCallPolicy.canAcceptState(false, true, null))
    }
}
