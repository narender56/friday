// FRIDAY's own tools, served in-process to the Agent SDK. All of them read, except the
// journal note, which writes only to FRIDAY's own data folder.
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { recentActivity } from './context.js';
import { KINDS } from './mentor.js';

const text = (t) => ({ content: [{ type: 'text', text: t }] });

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
        'journal_read',
        "Read the user's development journal: the strengths, gaps, topics, feedback, goals and wins noted so far.",
        { days: z.number().int().min(1).max(3650).default(90) },
        async ({ days }) => text(mentor.asText(days)),
        { annotations: { readOnlyHint: true } },
      ),
    ],
  });
}
