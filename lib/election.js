#!/usr/bin/env node
/**
 * Leader Election
 * Priority-based leader election with distributed consensus
 */

const { PriorityManager } = require('./priority');
const { CredentialStore } = require('./store');

const ELECTION_TIMEOUT_MS = 5000;

class LeaderElection {
  constructor(store = new CredentialStore()) {
    this.store = store;
    this.priority = new PriorityManager(store);
    this.electionInProgress = false;
    this.currentLeader = null;
  }

  /**
   * Start an election when primary is detected as down
   * Returns: { winner: nodeId, isMe: boolean }
   */
  async startElection(failedNodes = []) {
    if (this.electionInProgress) {
      console.log('[election] Election already in progress');
      return null;
    }

    this.electionInProgress = true;
    console.log('[election] Starting election...');

    try {
      // Get all available nodes sorted by priority
      const candidates = this.store.getNodesByPriority()
        .filter(n => !failedNodes.includes(n.id));

      if (candidates.length === 0) {
        console.error('[election] No candidates available');
        return null;
      }

      // Simple priority-based election: lowest priority wins
      const winner = candidates[0];
      const isMe = this.priority.shouldTakeOver(failedNodes);

      console.log(`[election] Winner: ${winner.id} (priority ${winner.priority})`);
      console.log(`[election] Am I the winner? ${isMe}`);

      this.currentLeader = winner.id;
      return { winner: winner.id, isMe };

    } finally {
      this.electionInProgress = false;
    }
  }

  /**
   * Check if we should yield to a returning primary
   */
  shouldYieldTo(nodeId) {
    const node = this.store.getNode(nodeId);
    if (!node) return false;

    const myPriority = this.priority.getLocalPriority();
    return node.priority < myPriority;
  }

  /**
   * Get current leader
   */
  getLeader() {
    return this.currentLeader;
  }

  /**
   * Announce ourselves as the new leader
   */
  announceLeadership() {
    const nodeId = this.priority.registerLocal(
      this.priority.getLocalPriority(),
      'primary'
    );
    this.currentLeader = nodeId;
    console.log(`[election] Announced leadership: ${nodeId}`);
    return nodeId;
  }
}

module.exports = { LeaderElection };
