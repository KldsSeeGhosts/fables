package expo.modules.t3composereditor

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ComposerRevisionTest {
  private val revision = ComposerRevision()

  @Test
  fun aResetAppliesWhileTheEditorIsAheadAndStampsLaterEvents() {
    repeat(7) { revision.nextEvent() }
    // JS acknowledged five events when it rendered the send's reset.
    assertNull(revision.admit(5, 0))
    assertEquals(true, revision.admit(5, 1))
    assertEquals(1, revision.resetGeneration)
    assertEquals(6, revision.nextEvent())
  }

  @Test
  fun aRepeatedResetPayloadIsAnOrdinaryDocument() {
    revision.admit(0, 3)
    revision.nextEvent()
    assertNull(revision.admit(0, 3))
    assertEquals(false, revision.admit(1, 3))
  }

  @Test
  fun anOlderGenerationNeverRewindsTheReset() {
    revision.admit(0, 4)
    assertEquals(false, revision.admit(0, 2))
    assertEquals(4, revision.resetGeneration)
  }

  @Test
  fun aRemountedViewContinuesFromTheRevisionJsKept() {
    assertEquals(false, revision.admit(12, 0))
    assertEquals(13, revision.nextEvent())
  }

  @Test
  fun aDocumentWithoutARevisionIsIgnored() {
    assertNull(revision.admit(-1, 5))
    assertEquals(0, revision.resetGeneration)
  }
}
