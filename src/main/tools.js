// FRIDAY's own tools, served in-process to the Agent SDK. The reading ones run freely; the ones
// that act on the Mac (screen, mouse, keyboard, apps, AppleScript) wait for the user's yes (policy.js).
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { recentActivity } from './context.js';
import { KINDS } from './mentor.js';
import * as mac from './mac.js';

const text = (t) => ({ content: [{ type: 'text', text: t }] });
const failed = (e) => ({ content: [{ type: 'text', text: `It did not work: ${e.message || e}` }], isError: true });
const safely = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (e) {
    return failed(e);
  }
};

export function fridayTools({ settings, mentor, meeting }) {
  return createSdkMcpServer({
    name: 'friday',
    version: '0.1.0',
    tools: [
      tool(
        'recent_activity',
        "The user's own recent work: their git commits on every branch of the project and the Claude Code sessions they ran there, since a point in time. Use it for 'what did we implement yesterday', the daily update, and reminders about unfinished work.",
        { since: z.string().describe("'today', 'yesterday' (Friday on a Monday), 'last week', '3 days' or an ISO date").default('yesterday') },
        async ({ since }) => text(await recentActivity(settings.get('projectDir'), since)),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        'meeting_transcript',
        'The live transcript of the meeting the user is in (meeting mode). Speakers are "Me" (the user\'s microphone) and "Others" (the meeting audio). Empty when meeting mode is off.',
        { minutes: z.number().int().min(0).max(240).default(0).describe('only the last N minutes; 0 for all') },
        async ({ minutes }) => text(meeting.active || meeting.lines.length ? `${meeting.title}\n${meeting.transcript(minutes)}` : 'Meeting mode is off.'),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        'journal_note',
        "Add a note to the user's development journal (FRIDAY's own file). Use it sparingly, for something worth remembering about their growth: a strength shown, a knowledge gap, a topic to study, feedback given, a goal, a win. Always tell the user when you add one.",
        {
          kind: z.enum(KINDS),
          text: z.string().min(3).max(1000),
          evidence: z.string().max(500).default('').describe('what this is based on: a work item, a commit, the conversation'),
        },
        async (args) => {
          const n = mentor.add(args);
          return text(`Noted (${n.kind}) at ${n.at}.`);
        },
      ),
      tool(
        'permissions',
        'Whether macOS lets FRIDAY see the screen (Screen Recording) and use the mouse and keyboard (Accessibility). Check this when a screen action fails.',
        {},
        async () => {
          const a = await mac.access();
          return text(`screen recording: ${a.screen ? 'allowed' : 'not allowed'}; accessibility (mouse, keyboard): ${a.accessibility ? 'allowed' : 'not allowed'}${a.helper ? '' : ` (helper: ${a.error})`}. The user grants these in System Settings > Privacy & Security; FRIDAY's Settings has buttons that open the right page.`);
        },
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        'screenshot',
        "Look at the user's main screen. Returns an image; use its pixel coordinates for click and scroll (they are converted to the screen for you). Take a new one after each step to check what happened.",
        {},
        safely(async () => {
          const s = await mac.screenshot();
          return { content: [{ type: 'image', data: s.data, mimeType: 'image/png' }, { type: 'text', text: `Screenshot ${s.width}x${s.height}. If it shows only the desktop picture, Screen Recording is not allowed yet.` }] };
        }),
      ),
      tool(
        'click',
        'Click at a point of the last screenshot. Say in `what` what you are clicking, in a few words (the user sees it before allowing).',
        {
          x: z.number(),
          y: z.number(),
          what: z.string().max(80).describe('what is clicked, e.g. "the Send button"'),
          button: z.enum(['left', 'right']).default('left'),
          double: z.boolean().default(false),
        },
        safely(async ({ x, y, button, double }) => {
          await mac.click(x, y, double ? 'double' : button);
          return text('Clicked. Take a screenshot to see the result.');
        }),
      ),
      tool(
        'type_text',
        'Type text where the keyboard focus is (click into the field first).',
        { text: z.string().min(1).max(2000) },
        safely(async ({ text: t }) => {
          await mac.typeText(t);
          return text('Typed.');
        }),
      ),
      tool(
        'press_keys',
        'Press a key or shortcut, e.g. "return", "escape", "cmd+t", "cmd+shift+4", "down".',
        { keys: z.string().max(40), why: z.string().max(80).default('').describe('what the shortcut does, in a few words') },
        safely(async ({ keys }) => {
          await mac.pressKeys(keys);
          return text(`Pressed ${keys}.`);
        }),
      ),
      tool(
        'scroll',
        'Scroll at a point of the last screenshot. dy > 0 scrolls down, in pixels (300 is about a screenful of text).',
        { x: z.number(), y: z.number(), dx: z.number().default(0), dy: z.number() },
        safely(async ({ x, y, dx, dy }) => {
          await mac.scroll(x, y, dx, dy);
          return text('Scrolled.');
        }),
      ),
      tool(
        'open_app',
        'Open (or bring to the front) a Mac app by name, e.g. "Safari", "Microsoft Teams", "Visual Studio Code".',
        { name: z.string().min(1).max(80) },
        safely(async ({ name }) => {
          await mac.openApp(name);
          return text(`${name} is open.`);
        }),
      ),
      tool(
        'open_url',
        'Open a web or app link (https, mailto, msteams, slack, zoommtg, vscode) in the default app or a named one.',
        { url: z.string().max(2000), app: z.string().max(80).optional() },
        safely(async ({ url, app }) => {
          await mac.openUrl(url, app);
          return text('Opened.');
        }),
      ),
      tool(
        'run_applescript',
        "Run an AppleScript, the most reliable way to control Mac apps (Mail, Calendar, Music, Finder, System Events, app windows, system settings like volume or Dark Mode). Prefer it over clicking when an app is scriptable. Say in `purpose` what it does, in plain words (the user sees it before allowing).",
        { script: z.string().min(1).max(8000), purpose: z.string().max(100) },
        safely(async ({ script }) => text((await mac.applescript(script)) || 'Done.')),
      ),
      tool(
        'journal_read',
        "Read the user's development journal: the strengths, gaps, topics, feedback, goals and wins noted so far.",
        { days: z.number().int().min(1).max(3650).default(90) },
        async ({ days }) => text(mentor.asText(days)),
        { annotations: { readOnlyHint: true } },
      ),
    ],
  });
}
