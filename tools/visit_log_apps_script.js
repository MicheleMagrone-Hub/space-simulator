// Receiver for the anonymous visit log of the two pages (see the "Anonymous visit
// log" block in index.html and in catalogue/index.html).
//
// This file is NOT part of either site. It is pasted into a Google Sheet:
//   1. Create a new Google Sheet.
//   2. Extensions > Apps Script; replace the sample code with this file; Save.
//   3. Deploy > New deployment > type "Web app"; Execute as: Me; Who has
//      access: Anyone; Deploy (and authorise it when asked).
//   4. Copy the web app address (it ends in /exec) into ENDPOINT in the pages.
// Each note the pages send becomes one row. Nothing identifies the visitor: no
// name, no account, no address; just the device type, language and screen size
// the browser reports.
function doPost(e) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  var note = {};
  try { note = JSON.parse(e.postData.contents); } catch (err) { /* ignore anything that is not a note */ }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['When', 'Site', 'Visit', 'What happened', 'Detail', 'Seconds on the page so far', 'Device', 'Language', 'Screen', 'Came from']);
  }
  var text = function (v) { return String(v == null ? '' : v).slice(0, 200); };
  sheet.appendRow([new Date(), text(note.site), text(note.visit), text(note.event), text(note.detail), Number(note.seconds) || 0,
    text(note.device), text(note.lang), text(note.screen), text(note.from)]);
  return ContentService.createTextOutput('ok');
}
