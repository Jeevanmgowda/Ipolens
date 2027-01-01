/**
 * Registrar response fixtures.
 *  - MUFG Intime: the token and empty ("no record") answers were captured live on 2026-12-07 (no PAN of
 *    any person used); record rows use the field names the page's own script reads (SHARES, ALLOT, PEMNDG).
 *  - KFintech: field names from the status page's own script (App_Shares, All_Shares, Appln_No, DP_CLID).
 * Allotted / not-allotted rows are not captured yet: they need a PAN that applied. Refresh with
 * scripts/capture-registrar-fixtures.ts when a registrar changes format.
 */

export const linkintimeAllotted = {
  d: '<NewDataSet><Table><companyname>FOODLINK F&amp;B HOLDINGS (INDIA) LIMITED</companyname><NAME1>TEST HOLDER</NAME1><SHARES>78</SHARES><ALLOT>78</ALLOT><APPLICATION_NO>1234567890</APPLICATION_NO><DPCLID>IN30000012345678</DPCLID></Table></NewDataSet>',
};

export const linkintimeNotAllotted = {
  d: '<NewDataSet><Table><companyname>FOODLINK</companyname><SHARES>78</SHARES><ALLOT>0</ALLOT></Table></NewDataSet>',
};

export const linkintimeEmpty = { d: '<NewDataSet></NewDataSet>' };

/** Captured live: generateToken, and SearchOnPan for a PAN with no record (also what a failed request returns). */
export const mufgToken = { d: '012599308' };
export const mufgNoRecord = { d: '<NewDataSet />' };
export const mufgMessage = { d: '<NewDataSet><Table1><Msg>Invalid Request</Msg></Table1></NewDataSet>' };

/** Already-parsed JSON (some deployments return objects instead of XML strings). */
export const linkintimeJsonWrapped = { d: JSON.stringify([{ companyname: 'X', shares: '156', allot: '78' }]) };

export const kfintechAllotted = {
  data: [{ Appln_No: 'KF123', Name: 'TEST HOLDER', DP_CLID: '1208160000000000', Pan_No: 'ABCDE1234F', App_Shares: '156', All_Shares: '78' }],
};
export const kfintechNotAllotted = {
  data: [{ Appln_No: 'KF124', Name: 'TEST HOLDER', DP_CLID: '1208160000000000', Pan_No: 'ABCDE1234F', App_Shares: '78', All_Shares: '0' }],
};

/** The status page and the issuer list embedded in its script bundle. */
export const kfintechPage = '<!doctype html><html><head><script defer="defer" src="./static/js/main.36045f62.js"></script></head><body></body></html>';
export const kfintechBundle =
  'var x=1;const rf=JSON.parse(\'[{"clientId":"27626396940","name":"MUTHOOT MERCANTILE LIMITED NOVEMBER 2026"},{"clientId":"59226619680","name":"AJWA PROJECTS LIMITED"}]\');';

export const bigshareAllotted = { d: { APPLIED: '78', ALLOTED: '78', APPLICATION_NO: 'BS1' } };
export const bigshareNotFound = { d: { Message: 'No Record Found / Not Allotted' } };

/**
 * Maashitla: the company directory and the "no record" answer ({}) were captured live on 2027-01-01 with a
 * dummy PAN; record rows use the field names the page's own script reads (name, shares_applied, shares_allotted).
 */
export const maashitlaDirectory = {
  companies: [
    { company_name: 'JOHNSONCAB ELECTRICALS LIMITED', company_slug: 'johnsoncab-electricals-limited', created_at: '2026-12-10T04:21:36.690000', updated_at: '2026-12-10T04:21:36.690000' },
    { company_name: 'WATRANA RENTALS LIMITED', company_slug: 'watrana-rentals-limited', created_at: '2026-12-10T04:27:10.515000', updated_at: '2026-12-10T04:27:10.515000' },
  ],
};
export const maashitlaNoRecord = {};
export const maashitlaAllotted = { name: 'TEST HOLDER', shares_applied: '2000', shares_allotted: '1000' };
export const maashitlaNotAllotted = { name: 'TEST HOLDER', shares_applied: '2000', shares_allotted: '0' };

/**
 * Skyline: the company list, the search form, "No record found" and the expired-session message are trimmed
 * from pages captured live on 2027-01-01 with a dummy PAN. Record pages are NOT captured yet (they need a PAN
 * that applied): skylineRecord only builds plausible layouts, and anything unclear must go to the deep link.
 */
export const skylineList =
  '<select name="company" id="company"><option value="">Select Company</option>' +
  '<option value="2832">ATEN PAPERS &amp; FOAM LIMITED</option><option value="3218">ECO FUEL SYSTEMS INDIA  LIMITED</option>' +
  '<option value="389">SILKY OVERSEAS LIMITED (Inactive)</option></select>';
const skylinePage = (message: string, result = '') =>
  `<html><head><script src="https://www.google.com/recaptcha/api.js"></script></head><body><div id="main-content">${message}
  <form name="display_application" id="display_application" action="display_application.php" method="post">
  <label>Company Name</label><p>ECO FUEL SYSTEMS INDIA  LIMITED</p>
  <input type="text" id="application_no" name="application_no" maxlength="16"><input type="text" id="pan" name="pan" maxlength="10">
  <input type="hidden" name="csrf_token" id="csrf_token" value="b6e443479d9e"><input type="hidden" name="company" value="3218">
  <input type="hidden" name="action" value="search"></form><div class="fullwidth">${result}</div></div><footer></footer></body></html>`;
export const skylineForm = skylinePage('');
export const skylineNoRecord = skylinePage('<p class="error_message">\n No record found.<br><span>We could not find any application matching the details entered.</span></p>');
export const skylineExpired = skylinePage('<p class="error_message">\n Your session has expired, please try again!.</p>');
export const skylineRecord = (result: string) => skylinePage('', result);

export const captchaHtml = '<!DOCTYPE html><html><head><title>Verify</title></head><body><div class="g-recaptcha"></div></body></html>';
