/**
 * email.templates.ts
 * ---------------------------------------------------------------------------
 * Turns a queued email ("template name + values") into the real message: a
 * subject, a plain-text version and a simple HTML version.
 *
 * Rules these templates follow:
 *   - EVERY value is escaped before it goes into the HTML, so a name like
 *     "<script>" can never become markup;
 *   - a link is used only if it starts with http:// or https://;
 *   - the decline email never gives the INTERNAL reason or the private admin
 *     note; it shows only the optional personal note an admin chose to write;
 *   - when a guardian is on file she gets a COPY of the received / accepted /
 *     declined emails, worded for her ("guardianCopy" in the values) and
 *     without any sign-in button;
 *   - the review email ("submission-reviewed") never contains the feedback text or the
 *     scores - it only says that feedback is ready (those stay in the portal, for the
 *     privacy of students who are minors);
 *   - an unknown template, or a missing link where one is needed, returns
 *     null (the sender then marks the email as failed instead of sending
 *     something broken).
 */
import { RESET_LINK_TTL_MS, VERIFY_LINK_TTL_MS } from '../../auth/auth.constants';
import { WEB_EMAIL_BUILDERS } from '../../web/email/web-email.templates';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

type Payload = Record<string, unknown>;

interface Content {
  subject: string;
  greeting: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  footer?: string;
}

const BRAND = 'Girls Set Go';
const HOUR_MS = 60 * 60 * 1000;

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]);

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Only ordinary web links are allowed in emails. */
const safeUrl = (value: unknown): string | null => {
  const url = str(value);
  return /^https?:\/\/\S+$/i.test(url) ? url : null;
};

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "24 hours" or "7 days" - whichever reads best for the lifetime of a link. */
const lifetime = (ms: number): string => {
  const hours = Math.round(ms / HOUR_MS);
  return hours % 24 === 0 && hours >= 48 ? plural(hours / 24, 'day') : plural(hours, 'hour');
};

const greeting = (payload: Payload): string => (str(payload.fullName) ? `Hello ${str(payload.fullName)},` : 'Hello,');

/** True for the copy of a student's email that goes to her parent or guardian. */
const isGuardianCopy = (payload: Payload): boolean => payload.guardianCopy === true;
const studentName = (payload: Payload): string => str(payload.studentName) || 'the student';

const BUILDERS: Record<string, (payload: Payload) => Content | null> = {
  'verify-email': (p) => {
    const url = safeUrl(p.actionUrl);
    if (!url) return null;
    return {
      subject: 'Please confirm your email address',
      greeting: greeting(p),
      paragraphs: [`Thank you for applying to ${BRAND}. Please confirm that this email address is yours.`],
      action: { label: 'Confirm my email address', url },
      footer: `This link works once and expires in ${lifetime(VERIFY_LINK_TTL_MS)}. If you did not apply, you can ignore this email.`,
    };
  },

  'application-received': (p) => {
    if (isGuardianCopy(p)) {
      const student = studentName(p);
      return {
        subject: `We received ${student}'s application`,
        greeting: greeting(p),
        paragraphs: [
          `${student} has applied to ${BRAND}${str(p.preferredTrack) ? ` for the ${str(p.preferredTrack)} track` : ''}. You are receiving this copy because you are listed as the parent or guardian.`,
          `Our team will review the application and email ${student}, with a copy to you, as soon as a decision has been made.`,
        ],
      };
    }
    return {
      subject: 'We received your application',
      greeting: greeting(p),
      paragraphs: [
        str(p.preferredTrack)
          ? `Thank you for applying to ${BRAND}. We have received your application for the ${str(p.preferredTrack)} track.`
          : `Thank you for applying to ${BRAND}. We have received your application.`,
        'Our team will review it and email you as soon as a decision has been made.',
      ],
    };
  },

  'application-accepted': (p) => {
    const details = [
      str(p.trackName) && `Track: ${str(p.trackName)}`,
      str(p.courseTitle) && `Course: ${str(p.courseTitle)}`,
      str(p.cohortName) && `Cohort: ${str(p.cohortName)}`,
      str(p.startsOn) && str(p.endsOn) && `Runs from ${str(p.startsOn)} to ${str(p.endsOn)}`,
    ].filter((line): line is string => Boolean(line));

    // The guardian's copy has no sign-in button (the account is the student's).
    if (isGuardianCopy(p)) {
      const student = studentName(p);
      return {
        subject: `${student}'s application was accepted`,
        greeting: greeting(p),
        paragraphs: [
          `Good news: ${student}'s application to ${BRAND} has been accepted. You are receiving this copy because you are listed as the parent or guardian.`,
          ...details,
        ],
      };
    }

    const url = safeUrl(p.actionUrl);
    if (!url) return null;
    return {
      subject: 'Your application was accepted',
      greeting: greeting(p),
      paragraphs: ['Congratulations! Your application to Girls Set Go has been accepted.', ...details],
      action: { label: 'Sign in to start learning', url },
    };
  },

  // The internal reason and the private admin note are never included - only the
  // optional personal note an admin chose to write for the student.
  'application-declined': (p) => {
    const note = str(p.personalNote);
    const noteParagraph = note ? [`A personal note from our team: ${note}`] : [];

    if (isGuardianCopy(p)) {
      const student = studentName(p);
      return {
        subject: `About ${student}'s application`,
        greeting: greeting(p),
        paragraphs: [
          `Thank you for your interest in ${BRAND} on behalf of ${student}.`,
          `After careful review, we are unable to offer ${student} a place at this time. You are receiving this copy because you are listed as the parent or guardian.`,
          ...noteParagraph,
        ],
      };
    }
    return {
      subject: 'About your application',
      greeting: greeting(p),
      paragraphs: [
        `Thank you for your interest in ${BRAND}.`,
        'After careful review, we are unable to offer you a place at this time. We appreciate the time you took to apply.',
        ...noteParagraph,
      ],
    };
  },

  'password-reset': (p) => {
    const url = safeUrl(p.actionUrl);
    if (!url) return null;
    const minutes = typeof p.expiresInMinutes === 'number' ? p.expiresInMinutes : RESET_LINK_TTL_MS / 60_000;
    return {
      subject: 'Reset your password',
      greeting: greeting(p),
      paragraphs: ['We received a request to reset the password for your account.'],
      action: { label: 'Choose a new password', url },
      footer: `This link works once and expires in ${plural(minutes, 'minute')}. If you did not ask for this, you can ignore this email and your password will stay the same.`,
    };
  },

  // Tells the admins what instructors published this week and how many template suggestions wait.
  'course-weekly-summary': (p) => {
    const words = (value: unknown) => (typeof value === 'string' ? value : '');
    const whole = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
    const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
    const cohorts = Array.isArray(p.cohorts) ? (p.cohorts as Record<string, unknown>[]) : [];
    const pending = whole(p.pendingSuggestions);
    const arrived = whole(p.newSuggestions);
    const total = whole(p.totalVersions);

    const paragraphs: string[] = [`Here is what instructors changed in the courses between ${words(p.periodStart)} and ${words(p.periodEnd)}.`];
    if (cohorts.length === 0) {
      paragraphs.push('No instructor published a course change this week.');
    } else {
      paragraphs.push(`${total} ${plural(total, 'version was', 'versions were')} published by instructors:`);
      for (const cohort of cohorts) {
        const versions = whole(cohort.versions);
        const restores = whole(cohort.restores);
        const people = Array.isArray(cohort.publishers) ? (cohort.publishers as unknown[]).filter((name): name is string => typeof name === 'string').join(', ') : '';
        paragraphs.push(
          `${words(cohort.cohortName)} (${words(cohort.courseTitle)}): ${versions} ${plural(versions, 'version', 'versions')}` +
            `${restores > 0 ? `, including ${restores} ${plural(restores, 'restore', 'restores')}` : ''}${people ? ` - by ${people}` : ''}.`,
        );
      }
      const more = whole(p.moreCohorts);
      if (more > 0) paragraphs.push(`...and ${more} more ${plural(more, 'cohort', 'cohorts')}.`);
    }
    paragraphs.push(
      pending > 0
        ? `${pending} template ${plural(pending, 'suggestion is', 'suggestions are')} waiting for your review${arrived > 0 ? ` (${arrived} arrived this week)` : ''}.`
        : 'No template suggestions are waiting for review.',
    );

    const url = words(p.actionUrl);
    return {
      subject: cohorts.length > 0 ? `Course changes this week: ${total} ${plural(total, 'version', 'versions')} published` : 'Course summary for this week',
      greeting: greeting(p),
      paragraphs,
      action: /^https?:\/\//.test(url) ? { label: pending > 0 ? 'Review the suggestions' : 'Open the admin area', url } : undefined,
      footer: 'You get this email once a week. An admin can turn it off in the settings.',
    };
  },

  // Tells a student her work was reviewed. It never includes the feedback or the scores.
  'submission-reviewed': (p) => {
    const url = safeUrl(p.actionUrl);
    if (!url) return null;

    const title = str(p.assignmentTitle) || 'your assignment';
    const outcome = str(p.outcome);
    const updated = p.updated === true;

    const paragraphs = [updated ? `Your instructor has updated their review of "${title}".` : `Your instructor has reviewed "${title}".`];
    if (outcome === 'COMPLETED') {
      paragraphs.push('It has been marked complete. Well done!');
    } else if (outcome === 'NEEDS_REVISION') {
      paragraphs.push(
        str(p.resubmitBy)
          ? `Your instructor suggests some changes. You can send a new version until ${str(p.resubmitBy)}.`
          : 'Your instructor suggests some changes. You can send a new version.',
      );
    } else {
      paragraphs.push('Your feedback is ready to read.');
    }
    paragraphs.push('Sign in to see your scores and feedback.');

    return {
      subject: updated ? `Update on your feedback: ${title}` : `You have feedback on ${title}`,
      greeting: greeting(p),
      paragraphs,
      action: { label: 'See my feedback', url },
      footer: 'For your privacy, we never put your feedback or scores in an email.',
    };
  },

  'instructor-invite': (p) => {
    const url = safeUrl(p.actionUrl);
    if (!url) return null;
    const days = typeof p.expiresInDays === 'number' ? p.expiresInDays : 7;
    return {
      subject: `You have been invited to teach at ${BRAND}`,
      greeting: greeting(p),
      paragraphs: [
        str(p.invitedBy)
          ? `${str(p.invitedBy)} has invited you to join ${BRAND} as an instructor.`
          : `You have been invited to join ${BRAND} as an instructor.`,
        'Please choose a password to activate your account.',
      ],
      action: { label: 'Set my password', url },
      footer: `This link works once and expires in ${plural(days, 'day')}.`,
    };
  },

  // --- website emails (forms, notify-me): their wording lives in src/web/email/web-email.templates.ts ---
  ...WEB_EMAIL_BUILDERS,
};

function build(content: Content): RenderedEmail {
  const signOff = `The ${BRAND} team`;

  const text = [
    content.greeting,
    '',
    ...content.paragraphs.flatMap((paragraph) => [paragraph, '']),
    ...(content.action ? [`${content.action.label}:`, content.action.url, ''] : []),
    ...(content.footer ? [content.footer, ''] : []),
    signOff,
  ].join('\n');

  const paragraphs = content.paragraphs
    .map((paragraph) => `<p style="margin:0 0 14px;line-height:1.5;">${escapeHtml(paragraph)}</p>`)
    .join('\n');

  const action = content.action
    ? `<p style="margin:24px 0;"><a href="${escapeHtml(content.action.url)}" style="background:#6b21a8;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;">${escapeHtml(content.action.label)}</a></p>
<p style="margin:0 0 14px;font-size:12px;color:#666666;line-height:1.5;">If the button does not work, copy this link into your browser:<br>${escapeHtml(content.action.url)}</p>`
    : '';

  const footer = content.footer
    ? `<p style="margin:0 0 14px;font-size:12px;color:#666666;line-height:1.5;">${escapeHtml(content.footer)}</p>`
    : '';

  const html = `<!doctype html>
<html>
<body style="margin:0;padding:24px;background:#f4f4f7;font-family:Arial,Helvetica,sans-serif;color:#222222;">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:28px;">
<h2 style="margin:0 0 20px;color:#6b21a8;">${escapeHtml(BRAND)}</h2>
<p style="margin:0 0 14px;">${escapeHtml(content.greeting)}</p>
${paragraphs}
${action}
${footer}
<p style="margin:20px 0 0;">${escapeHtml(signOff)}</p>
</div>
</body>
</html>`;

  return { subject: content.subject, text, html };
}

/** The message for a queued email, or null when it cannot be built. */
export function renderEmail(template: string, payload: unknown): RenderedEmail | null {
  // Own keys only, so a name like "constructor" can never pick up a built-in.
  if (!Object.prototype.hasOwnProperty.call(BUILDERS, template)) return null;
  const builder = BUILDERS[template];

  const values: Payload = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Payload) : {};
  const content = builder(values);
  return content ? build(content) : null;
}

/** Names of every template this file can build (handy for tests). */
export const KNOWN_EMAIL_TEMPLATES = Object.keys(BUILDERS);