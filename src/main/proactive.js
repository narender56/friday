// Proactive help, opt-in only. FRIDAY never speaks unprompted: she shows one quiet
// notification, and does the work only when you click it.
export class Proactive {
  constructor({ settings, notify, run }) {
    this.settings = settings;
    this.notify = notify; // ({title, body, onClick})
    this.run = run; // (kind) => void
    this.lastDay = {};
    this.timer = setInterval(() => this.tick(), 60 * 1000);
  }

  tick(now = new Date()) {
    const p = this.settings.get('proactive') || {};
    const today = now.toDateString();
    const hhmm = now.toTimeString().slice(0, 5);
    const weekday = now.getDay() >= 1 && now.getDay() <= 5;
    if (!weekday) return;
    if (p.morningBrief && hhmm >= (p.morningBriefTime || '09:00') && this.lastDay.brief !== today) {
      this.lastDay.brief = today;
      this.notify({ title: 'Morning brief', body: 'Your standup update and anything blocked are ready when you are.', onClick: () => this.run('standup') });
    }
    if (p.learningTopic && hhmm >= '13:30' && this.lastDay.topic !== today) {
      this.lastDay.topic = today;
      this.notify({ title: "Today's learning topic", body: 'One topic picked from your recent work and journal. Click to see it.', onClick: () => this.run('learning') });
    }
  }

  stop() {
    clearInterval(this.timer);
  }
}
