// "Add to Calendar": a link Google Calendar fills in from, and a file for Apple Calendar and Outlook.

export type CalendarRide = {
  routeId: string;
  name: string;
  departureAt: string;
  finishAt: string;
  notes: string;
  url: string;
};

const stamp = (at: string) =>
  `${new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;

export const googleUrl = (ride: CalendarRide) =>
  `https://calendar.google.com/calendar/render?${new URLSearchParams({
    action: 'TEMPLATE',
    text: ride.name,
    dates: `${stamp(ride.departureAt)}/${stamp(ride.finishAt)}`,
    details: `${ride.notes}\n\n${ride.url}`,
  })}`;

const escaped = (text: string) =>
  text.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');

/** RFC 5545: lines are at most 75 octets, and a space continues the one before. */
const fold = (line: string) => {
  const out = [''];
  let octets = 0;
  for (const character of line) {
    const size = new TextEncoder().encode(character).length;
    if (octets + size > 74) {
      out.push('');
      octets = 0;
    }
    out[out.length - 1] += character;
    octets += size;
  }
  return out.join('\r\n ');
};

/** The same ride keeps its UID, so adding it twice updates it. */
export const ics = (ride: CalendarRide, now: Date) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Ride On//ride-on.cc//EN',
    'BEGIN:VEVENT',
    `UID:${ride.routeId}-${stamp(ride.departureAt)}@ride-on.cc`,
    `DTSTAMP:${stamp(now.toISOString())}`,
    `DTSTART:${stamp(ride.departureAt)}`,
    `DTEND:${stamp(ride.finishAt)}`,
    `SUMMARY:${escaped(ride.name)}`,
    `DESCRIPTION:${escaped(`${ride.notes}\n\n${ride.url}`)}`,
    `URL:${ride.url}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n');
