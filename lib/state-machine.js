#!/usr/bin/env node
/**
 * Failover State Machine
 * INIT → NODE → ELECTION → GATEWAY → MIGRATE → NODE
 */

const EventEmitter = require('events');

const STATES = {
  INIT: 'INIT',
  NODE: 'NODE',
  ELECTION: 'ELECTION',
  GATEWAY: 'GATEWAY',
  MIGRATE: 'MIGRATE'
};

const TRANSITIONS = {
  [STATES.INIT]: {
    gatewayFound: STATES.NODE,
    noGateway: STATES.ELECTION
  },
  [STATES.NODE]: {
    primaryDown: STATES.ELECTION,
    shutdown: null
  },
  [STATES.ELECTION]: {
    iWin: STATES.GATEWAY,
    otherWins: STATES.NODE
  },
  [STATES.GATEWAY]: {
    primaryReturns: STATES.MIGRATE,
    shutdown: null
  },
  [STATES.MIGRATE]: {
    migrationComplete: STATES.NODE,
    migrationFailed: STATES.GATEWAY
  }
};

class FailoverStateMachine extends EventEmitter {
  constructor() {
    super();
    this.state = STATES.INIT;
    this.stateData = {};
    this.history = [];
  }

  getState() {
    return this.state;
  }

  transition(event, data = {}) {
    const allowed = TRANSITIONS[this.state];
    if (!allowed || !(event in allowed)) {
      console.error(`[state] Invalid transition: ${this.state} + ${event}`);
      return false;
    }

    const nextState = allowed[event];
    if (nextState === null) {
      this.emit('shutdown', { from: this.state, event });
      return true;
    }

    const prevState = this.state;
    this.state = nextState;
    this.stateData = data;
    this.history.push({
      from: prevState,
      to: nextState,
      event,
      timestamp: new Date().toISOString()
    });

    console.log(`[state] ${prevState} → ${nextState} (${event})`);
    this.emit('transition', { from: prevState, to: nextState, event, data });
    this.emit(nextState.toLowerCase(), data);

    return true;
  }

  is(state) {
    return this.state === state;
  }

  isMonitoring() {
    return this.state === STATES.NODE;
  }

  isGateway() {
    return this.state === STATES.GATEWAY;
  }

  getHistory() {
    return this.history;
  }
}

module.exports = { FailoverStateMachine, STATES };
