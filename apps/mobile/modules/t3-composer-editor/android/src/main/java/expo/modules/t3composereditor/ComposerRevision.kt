package expo.modules.t3composereditor

/**
 * The editor's side of the JS revision contract, shared with iOS. Every event carries the event
 * count and the reset generation the editor had applied; JS drops events from before a reset.
 */
internal class ComposerRevision {
  var eventCount = 0
    private set
  var resetGeneration = 0
    private set

  fun nextEvent(): Int {
    eventCount += 1
    return eventCount
  }

  /**
   * Returns null for a document older than the editor's own events, otherwise whether it is a
   * reset. A reset (send, discard, draft switch) wins over native edits it could not see, and the
   * revision restarts at the count JS last acknowledged so later events and parent edits line up.
   */
  fun admit(mostRecentEventCount: Int, documentResetGeneration: Int): Boolean? {
    if (mostRecentEventCount < 0) return null
    val isReset = documentResetGeneration > resetGeneration
    if (!isReset && mostRecentEventCount < eventCount) return null
    if (isReset) resetGeneration = documentResetGeneration
    // A remounted view starts at zero while JS keeps its revision; continue from JS's.
    eventCount = mostRecentEventCount
    return isReset
  }
}
