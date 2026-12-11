// The companion: turns audio segments and typed text into requests, drives the orb's
// state (standby, listening, thinking, speaking, muted) and decides what is spoken.
import { EventEmitter } from 'node:events';
import { detectWake } from './asr.js';
import { SentenceSplitter } from './tts.js';

export const ACKS = ['Yes?', "I'm here.", 'Go ahead.', "What's up?", 'Listening.'];
const STOP = /^(stop|cancel|never mind|nevermind|be quiet|shut up|that's enough|thanks that's all|thank you that's all|go to sleep)\.?$/i;
const SPOKEN_CHANNELS = new Set(['voice']);
// Answers to "May I ...?"
const YES = /^(yes|yeah|yep|yup|sure|ok(ay)?|go ahead|go for it|do it|please( do)?|allow( it)?|fine|go|sounds good|correct|absolutely|of course|alright|right)\b/i;
const YES_ALL = /(for (this|the) (whole )?(conversation|session|task)|always|don't ask( me)? again|yes to (all|everything)|keep going)/i;
const NO = /^(no|nope|nah|don'?t|do not|stop|cancel|wait|deny|never ?mind|not now|hold on)\b/i;

// In a follow-up window, these end the conversation quietly instead of becoming a question.
const CLOSERS = /^(thanks?( you)?( friday)?|thank you( so much| very much)?|ok(ay)?|great|cool|perfect|nice|got it|that's (all|it|great)|no|nope|nothing|all good|bye|goodbye|see you)[.!]*$/i;

export class Companion extends EventEmitter {
  constructor({ settings, brain, asr, speaker, meeting }) {
    super();
    Object.assign(this, { settings, brain, asr, speaker, meeting });
    this.state = settings.get('micMuted') ? 'muted' : 'standby';
    this.splitter = new SentenceSplitter();
    this.audioBusy = false;
    this.listenTimer = null;
    this.wakeBusy = false;
    this.wakeQueued = null; // the newest segment that arrived while a wake check was running
    this.followUpPending = false; // a spoken answer finished well: listen once more without the wake word
    this.inFollowUp = false;
    this.speechActive = false;
    this.approvals = new Map(); // id -> { req, resolve }
    this.voiceApproval = null; // the approval waiting for a spoken yes or no
    this.lastChannel = 'text';
    brain.approver = (req) => this.#askApproval(req);
    brain.on('approval-closed', ({ id }) => this.#closeApproval(id));

    brain.on('delta', ({ text, channel }) => {
      if (this.turnTiming && !this.turnTiming.claudeMs) this.turnTiming.claudeMs = Date.now() - this.turnTiming.heard - this.turnTiming.asrMs;
      this.emit('ui', 'chat:delta', { text, channel });
      if (SPOKEN_CHANNELS.has(channel) && this.settings.get('speakReplies')) {
        for (const s of this.splitter.push(text)) this.speaker.say(s);
      }
      if (this.state === 'thinking' && SPOKEN_CHANNELS.has(channel)) this.#set('speaking');
    });
    brain.on('tool', (t) => this.emit('ui', 'chat:tool', t));
    brain.on('done', (d) => {
      this.followUpPending = d.ok && SPOKEN_CHANNELS.has(d.channel) && this.settings.get('followUp') !== false;
      if (SPOKEN_CHANNELS.has(d.channel) && this.settings.get('speakReplies')) {
        for (const s of this.splitter.flush()) this.speaker.say(s);
        if (!d.ok && d.error) this.speaker.say(this.#errorLine(d.error));
      }
      this.emit('ui', 'chat:done', d);
      this.#maybeIdle();
    });
    brain.on('auth-needed', () => this.emit('ui', 'auth:needed', {}));
    speaker.on('clip', () => {
      const tt = this.turnTiming;
      if (tt?.claudeMs && !tt.done) {
        tt.done = true;
        // After you stop talking: transcribe, Claude's first words, her first sound.
        this.emit('timing', `voice turn: transcribe ${tt.asrMs} ms, Claude first words +${tt.claudeMs} ms, first sound at ${Date.now() - tt.heard} ms`);
      }
      this.audioBusy = true;
      if (this.state !== 'listening') this.#set('speaking');
    });
  }

  #errorLine(err) {
    if (/auth|login|401|api key/i.test(err)) return "I can't reach Claude yet: I need you to sign in. The steps are in my settings.";
    if (/interrupt/i.test(err)) return '';
    return "Sorry, something went wrong on my side. The details are in the panel.";
  }

  #set(state) {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', state);
  }

  #maybeIdle() {
    if (this.brain.busy || this.audioBusy || this.state === 'listening' || this.state === 'muted') return;
    if (this.followUpPending) {
      // She has finished answering: keep the conversation open for a moment, no wake word needed.
      this.followUpPending = false;
      return this.listen({ followUp: true });
    }
    this.#set('standby');
  }

  // The orb window reports that its playback queue ran dry.
  audioIdle() {
    this.audioBusy = false;
    if (this.listenAfterSpeech) {
      this.listenAfterSpeech = false;
      if (this.voiceApproval) return this.listen({ followUp: true, keepBusy: true });
    }
    this.#maybeIdle();
  }

  setMuted(muted) {
    this.settings.update({ micMuted: muted });
    if (muted) {
      this.stop();
      this.#set('muted');
    } else this.#set('standby');
    this.emit('mic', !muted);
  }

  // Hotkey, orb click or the wake word with nothing after it: listen for one command.
  // followUp: right after she answered, for a shorter time.
  listen({ followUp = false, keepBusy = false } = {}) {
    if (this.state === 'muted') this.setMuted(false);
    if (!followUp && !keepBusy && (this.state === 'speaking' || this.brain.busy)) this.stop();
    this.inFollowUp = followUp;
    this.#set('listening');
    this.emit('capture', 'command');
    this.#armListenTimer(followUp ? (this.settings.get('followUpSeconds') || 6) * 1000 : 9000);
  }

  #armListenTimer(ms) {
    clearTimeout(this.listenTimer);
    this.listenTimer = setTimeout(() => this.listenTimeout(), ms);
  }

  // The orb window heard speech start or end. While you talk, the listening window never closes.
  speech(active) {
    this.speechActive = active;
    if (this.state !== 'listening') return;
    if (active) clearTimeout(this.listenTimer);
    else this.#armListenTimer(4000); // the segment is on its way; a safety net if it was too short to send
  }

  listenTimeout() {
    if (this.state !== 'listening' || this.speechActive) return;
    this.inFollowUp = false;
    this.emit('capture', 'standby');
    this.#set('standby');
  }

  // Stop talking and thinking, now.
  stop() {
    clearTimeout(this.listenTimer);
    for (const id of [...this.approvals.keys()]) this.answerApproval(id, 'deny');
    this.followUpPending = false;
    this.inFollowUp = false;
    this.speaker.stop();
    this.splitter.flush();
    this.audioBusy = false;
    this.brain.interrupt();
    this.emit('capture', 'standby');
    if (this.state !== 'muted') this.#set('standby');
  }

  // --- permission before every action ---------------------------------------------------
  #askApproval(req) {
    return new Promise((resolve) => {
      this.approvals.set(req.id, { req, resolve });
      this.emit('ui', 'approval', req);
      if (this.lastChannel === 'voice') {
        // Ask out loud, then listen for the answer (no wake word needed).
        this.voiceApproval = req.id;
        const first = req.summary.charAt(0).toLowerCase() + req.summary.slice(1);
        this.speaker.say(`I'd like to ${first}. Is that OK?`);
        this.listenAfterSpeech = true;
      }
    });
  }

  // From the panel's buttons, or a spoken yes or no.
  answerApproval(id, answer) {
    const a = this.approvals.get(id);
    if (!a) return;
    this.approvals.delete(id);
    if (this.voiceApproval === id) this.voiceApproval = null;
    a.resolve(answer);
  }

  #closeApproval(id) {
    this.approvals.delete(id);
    if (this.voiceApproval === id) this.voiceApproval = null;
    this.emit('ui', 'approval:closed', { id });
    if (this.state === 'listening' && !this.voiceApproval) this.#set('thinking');
  }

  async #command(text, channel = 'voice') {
    const t = text.trim();
    if (!t) return;
    if (STOP.test(t)) {
      this.stop();
      return;
    }
    this.emit('ui', 'chat:user', { text: t, channel });
    this.lastChannel = channel;
    if (channel === 'voice') this.#set('thinking');
    await this.brain.send(t, channel);
  }

  // Typed in the panel (or a pasted transcript sent to a meeting channel).
  async typed(text, channel = 'text') {
    if (this.brain.busy) await this.brain.interrupt();
    this.lastChannel = channel;
    if (channel === 'text') return this.#command(text, 'text');
    this.emit('ui', 'meeting:assist', { kind: channel });
    return this.brain.send(text, channel);
  }

  // One speech segment from the orb window. source: mic | system. purpose: standby | command
  async segment({ pcm, source, purpose, seconds }) {
    if (this.state === 'muted' && source === 'mic') return;

    if (this.meeting.active) return this.#meetingSegment({ pcm, source });
    if (source !== 'mic') return;

    if (purpose === 'command' || this.state === 'listening') {
      const followUp = this.inFollowUp;
      this.inFollowUp = false;
      clearTimeout(this.listenTimer);
      this.#set('thinking');
      const t0 = Date.now();
      const { text } = await this.asr.transcribe(pcm, 'full');
      if (this.voiceApproval) {
        const id = this.voiceApproval;
        const said = text.trim();
        this.#note({ seconds, text: said, result: 'answer' });
        this.emit('capture', 'standby');
        if (NO.test(said)) return this.answerApproval(id, 'deny');
        if (YES.test(said) || YES_ALL.test(said)) return this.answerApproval(id, YES_ALL.test(said) ? 'allow-session' : 'allow');
        // Not a clear yes or no: ask once more, briefly.
        this.speaker.say('Sorry, yes or no?');
        this.listenAfterSpeech = true;
        return;
      }
      this.turnTiming = { heard: t0, asrMs: Date.now() - t0 };
      this.#note({ seconds, text, result: followUp ? 'follow-up' : 'command' });
      this.emit('capture', 'standby');
      // Saying "Friday" again while she listens is not a question.
      const { woke, remainder } = detectWake(text, this.settings.get('wakeWord'));
      const said = woke ? remainder : text;
      if (!said || (followUp && CLOSERS.test(said.trim()))) {
        this.#set('standby');
        if (!followUp && !woke) this.emit('ui', 'caption', { who: 'friday', text: "I didn't catch that." });
        if (woke && !said) return this.listen();
        return;
      }
      return this.#command(said, 'voice');
    }

    // Standby: listen for the wake word only.
    if (!this.settings.get('wakeWordEnabled') || seconds > 12) return;
    if (this.wakeBusy) {
      this.wakeQueued = { pcm, source, purpose, seconds }; // checked right after the current one
      return;
    }
    this.wakeBusy = true;
    try {
      await this.#wakeCheck(pcm, seconds);
    } finally {
      this.wakeBusy = false;
      const next = this.wakeQueued;
      this.wakeQueued = null;
      if (next) this.segment(next);
    }
  }

  async #wakeCheck(pcm, seconds) {
    const wakeWord = this.settings.get('wakeWord');
    // The tiny model listens first. A short clip it did not match ("Friday", "Hey Friday, ...")
    // gets a second opinion from the larger model, which copes better with accents and distance.
    // Measured with the matcher's rules (8 voices x clean, noisy, soft): both caught 120/120 calls
    // and woke on 0/96 look-alikes, so the second opinion adds hits without adding false wakes.
    const first = await this.asr.transcribe(pcm, 'wake');
    let hit = detectWake(first.text, wakeWord);
    let heard = first.text;
    if (!hit.woke && seconds <= 4 && first.text) {
      const second = await this.asr.transcribe(pcm, 'full');
      hit = detectWake(second.text, wakeWord);
      heard = hit.woke ? second.text : `${first.text} / ${second.text}`;
    }
    this.#note({ seconds, text: heard, result: hit.woke ? 'woke' : 'ignored' });
    if (!hit.woke) return;
    if (this.state === 'speaking' || this.brain.busy) this.stop();
    let { remainder } = hit;
    if (remainder) {
      // The request after the wake word: transcribe it again with the better model.
      remainder = detectWake((await this.asr.transcribe(pcm, 'full')).text, wakeWord).remainder || remainder;
    }
    if (remainder.split(' ').filter(Boolean).length >= 2) return this.#command(remainder, 'voice');
    this.speaker.say(ACKS[Math.floor(Math.random() * ACKS.length)]);
    this.listen();
  }

  // The last wake checks, in memory only (Settings › Voice check), to see what she heard.
  #note(entry) {
    this.voiceLog = [{ at: new Date().toISOString(), seconds: Math.round(entry.seconds * 10) / 10, text: entry.text, result: entry.result }, ...(this.voiceLog || [])].slice(0, 25);
    this.emit('ui', 'voice:log', this.voiceLog[0]);
  }

  async #meetingSegment({ pcm, source }) {
    const { text } = await this.asr.transcribe(pcm, 'full');
    if (!text) return;
    const speaker = source === 'mic' ? 'Me' : 'Others';
    // "Friday, help me answer" spoken quietly: a private suggestion, never spoken aloud.
    if (source === 'mic') {
      const { woke, remainder } = detectWake(text, this.settings.get('wakeWord'));
      if (woke) {
        if (/help|answer|respond|reply|what do i say/i.test(remainder) || !remainder) return this.helpAnswer();
        return this.meetingAsk(remainder);
      }
    }
    this.meeting.add(speaker, text);
  }

  // --- meeting copilot -------------------------------------------------------------
  helpAnswer() {
    if (!this.meeting.active) return this.typed('Help me answer: what is the open question, and what should I say?');
    this.emit('ui', 'meeting:assist', { kind: 'suggest' });
    return this.brain.send(
      `Help me answer. Here is the last part of the meeting transcript ("Me" is me, "Others" is everyone else):\n\n${this.meeting.transcript(6)}\n\nFind the most recent question or request directed at me. Look up the facts you need (work items, commits, code) before answering. Draft what I should say.`,
      'meeting-suggest',
    );
  }

  meetingAsk(question) {
    this.emit('ui', 'meeting:assist', { kind: 'explain' });
    return this.brain.send(`During the meeting I asked you privately: "${question}"\n\nRecent transcript for context:\n${this.meeting.transcript(5)}`, 'meeting-explain');
  }

  meetingSummary() {
    this.emit('ui', 'meeting:assist', { kind: 'summary' });
    return this.brain.send(
      `Summarize this meeting for me: the decisions, the action items (who, what, and whether it is mine), open questions, and anything I said I would follow up on. Mark anything you are unsure about.\n\nTranscript:\n${this.meeting.transcript()}`,
      'meeting-summary',
    );
  }

  standup() {
    this.emit('ui', 'meeting:assist', { kind: 'standup' });
    return this.brain.send(
      'Prepare my daily standup update. Use recent_activity since yesterday for what I did, and my work items in progress on the board for what I do today. Format: Yesterday / Today / Blockers, short lines I can read aloud in under a minute. Only claim what the evidence shows; mark guesses.',
      'standup',
    );
  }

  // Approved voice: only on an explicit click, routed to the meeting output device.
  speakInMeeting(text) {
    this.speaker.stop();
    this.speaker.say(text, { target: 'meeting' });
  }
}
