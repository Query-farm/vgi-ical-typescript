export const TEAM_FEED =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Query Farm//vgi-ical//EN\r\nX-WR-CALNAME:Team Calendar\r\nBEGIN:VEVENT\r\nUID:event-1@query.farm\r\nSUMMARY:Sprint Planning\r\nDESCRIPTION:Plan the next two-week sprint.\r\nDTSTART:20240115T093000Z\r\nDTEND:20240115T103000Z\r\nLOCATION:Conference Room A\r\nSTATUS:CONFIRMED\r\nORGANIZER:mailto:alice@query.farm\r\nATTENDEE:mailto:bob@query.farm\r\nATTENDEE:mailto:carol@query.farm\r\nRRULE:FREQ=WEEKLY;BYDAY=MO\r\nSEQUENCE:3\r\nEND:VEVENT\r\nBEGIN:VTODO\r\nUID:todo-1@query.farm\r\nSUMMARY:Write release notes\r\nDUE:20240120T170000Z\r\nSTATUS:NEEDS-ACTION\r\nPRIORITY:2\r\nPERCENT-COMPLETE:40\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
export const OPS_FEED =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Query Farm//vgi-ical//EN\r\nX-WR-CALNAME:Ops Calendar\r\nBEGIN:VEVENT\r\nUID:ops-1@query.farm\r\nSUMMARY:Deploy release\r\nDTSTART:20240310T150000Z\r\nDTEND:20240310T160000Z\r\nSTATUS:CONFIRMED\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:ops-2@query.farm\r\nSUMMARY:Retro\r\nDTSTART:20240311T170000Z\r\nDTEND:20240311T173000Z\r\nSTATUS:CONFIRMED\r\nEND:VEVENT\r\nBEGIN:VTODO\r\nUID:ops-todo-1@query.farm\r\nSUMMARY:Update changelog\r\nDUE:20240312T170000Z\r\nSTATUS:NEEDS-ACTION\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";

export function sqlText(value: string): string {
  return (
    "array_to_string([" +
    value
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => `'${line.replaceAll("'", "''")}'`)
      .join(",") +
    "], chr(10))"
  );
}
export const SAMPLE_BLOB_SQL = `${sqlText(TEAM_FEED)}::BLOB`;
