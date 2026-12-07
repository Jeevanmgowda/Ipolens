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

export const captchaHtml = '<!DOCTYPE html><html><head><title>Verify</title></head><body><div class="g-recaptcha"></div></body></html>';
