import { describe, it, expect, vi, afterEach } from 'vitest';
import { LinkIntimeAdapter, encryptMufgToken } from '@/lib/services/allotment/engine/linkintime.adapter';
import { KFintechAdapter, parseKfintechIssuers } from '@/lib/services/allotment/engine/kfintech.adapter';
import { BigshareAdapter } from '@/lib/services/allotment/engine/bigshare.adapter';
import { MaashitlaAdapter } from '@/lib/services/allotment/engine/maashitla.adapter';
import { SkylineAdapter } from '@/lib/services/allotment/engine/skyline.adapter';
import { AllotmentGatewayService } from '@/lib/services/allotment/engine/gateway';
import * as fx from './fixtures/registrars';

const json = (body: unknown, status = 200) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function mockFetch(...responses: Array<Response | Error>) {
  const fn = vi.fn();
  for (const r of responses) {
    if (r instanceof Error) fn.mockRejectedValueOnce(r);
    else fn.mockResolvedValueOnce(r);
  }
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

const PAN = 'ABCDE1234F';

describe('LinkIntime (MUFG Intime) adapter', () => {
  const a = new LinkIntimeAdapter();
  it('finds an issuer on the company list in the real response shape (XML with entities inside { d })', async () => {
    // Shape captured from in.mpms.mufg.com GetDetails on 2026-12-02.
    const list = {
      d:
        '<NewDataSet><Table><company_id>11973</company_id>' +
        '<companyname>Foodlink F&amp;B Holdings India Limited - IPO</companyname></Table>' +
        '<Table><company_id>11972</company_id><companyname>Other Issuer Limited - IPO</companyname></Table></NewDataSet>',
    };
    mockFetch(json(list), json(list));
    expect(await a.resolveCompanyId('Foodlink F&B Holdings (India) Ltd.')).toBe('11973');
    expect(await a.resolveCompanyId('Airpro Technology India Ltd.')).toBeNull();
  });
  it('maps shares > 0 to ALLOTTED (XML inside a stringified wrapper)', async () => {
    mockFetch(json(fx.mufgToken), json(fx.linkintimeAllotted));
    const r = await a.checkStatus('1234', PAN);
    expect(r.status).toBe('ALLOTTED');
    expect(r.sharesAllotted).toBe(78);
    expect(r.applicationNumber).toBe('1234567890');
  });
  it('maps zero shares to NOT_ALLOTTED', async () => {
    mockFetch(json(fx.mufgToken), json(fx.linkintimeNotAllotted));
    expect((await a.checkStatus('1234', PAN)).status).toBe('NOT_ALLOTTED');
  });
  it('maps an empty record to NOT_ALLOTTED, tagged NO_APPLICATION', async () => {
    mockFetch(json(fx.mufgToken), json(fx.linkintimeEmpty));
    const r = await a.checkStatus('1234', PAN);
    expect(r.status).toBe('NOT_ALLOTTED');
    expect(r.errorCode).toBe('NO_APPLICATION');
  });
  it('keeps a zero-share answer as a plain NOT_ALLOTTED (the PAN applied)', async () => {
    mockFetch(json(fx.mufgToken), json(fx.linkintimeNotAllotted));
    expect((await a.checkStatus('1234', PAN)).errorCode).toBeUndefined();
  });
  it('handles a JSON string wrapper', async () => {
    mockFetch(json(fx.mufgToken), json(fx.linkintimeJsonWrapped));
    const r = await a.checkStatus('1234', PAN);
    expect(r.status).toBe('ALLOTTED');
    expect(r.sharesAllotted).toBe(78);
  });
  it('sends the search with the encrypted one-time token, in the token request\'s session', async () => {
    const fetchFn = mockFetch(
      new Response(JSON.stringify(fx.mufgToken), { status: 200, headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'ASP.NET_SessionId=abc; path=/; HttpOnly' } }),
      json(fx.linkintimeAllotted)
    );
    const r = await a.checkStatus('11971', PAN);
    expect(r.status).toBe('ALLOTTED');
    expect(r.sharesApplied).toBe(78);
    expect(r.applicationNumber).toBe('1234567890');
    const [tokenUrl] = fetchFn.mock.calls[0];
    expect(String(tokenUrl)).toContain('IPO.aspx/generateToken');
    const [searchUrl, init] = fetchFn.mock.calls[1];
    expect(String(searchUrl)).toContain('IPO.aspx/SearchOnPan');
    expect(JSON.parse(init.body)).toEqual({ clientid: '11971', PAN, IFSC: '', CHKVAL: '1', token: encryptMufgToken('012599308') });
    expect(init.headers.Cookie).toBe('ASP.NET_SessionId=abc');
  });
  it('encrypts the token like the page does (CryptoJS AES-128-CBC, key = iv = 8080808080808080)', () => {
    expect(encryptMufgToken('012599308')).toBe('09q+PrsFfOPxYjwq483ILw=='); // same as crypto-js 4 in the page
  });
  it('reads the real "no record" answer as NO_APPLICATION', async () => {
    mockFetch(json(fx.mufgToken), json(fx.mufgNoRecord));
    const r = await a.checkStatus('11971', PAN);
    expect(r.status).toBe('NOT_ALLOTTED');
    expect(r.errorCode).toBe('NO_APPLICATION');
  });
  it('treats a server message (Table1/Msg) as needing manual verification', async () => {
    mockFetch(json(fx.mufgToken), json(fx.mufgMessage));
    expect((await a.checkStatus('11971', PAN)).status).toBe('MANUAL_VERIFICATION_REQUIRED');
  });
  it('falls back when the token cannot be fetched', async () => {
    mockFetch(new Response('down', { status: 503 }));
    expect((await a.checkStatus('11971', PAN)).status).toBe('MANUAL_VERIFICATION_REQUIRED');
  });
  it('falls back to manual verification on 403', async () => {
    mockFetch(json(fx.mufgToken), new Response('Forbidden', { status: 403 }));
    const r = await a.checkStatus('1234', PAN);
    expect(r.status).toBe('MANUAL_VERIFICATION_REQUIRED');
    expect(r.errorCode).toBe('HTTP_ERROR');
  });
  it('falls back on timeout', async () => {
    const err = new Error('timed out');
    err.name = 'TimeoutError';
    mockFetch(err);
    const r = await a.checkStatus('1234', PAN);
    expect(r.status).toBe('MANUAL_VERIFICATION_REQUIRED');
    expect(r.errorCode).toBe('TIMEOUT');
  });
  it('falls back on an HTML / CAPTCHA body', async () => {
    mockFetch(json(fx.mufgToken), new Response(fx.captchaHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const r = await a.checkStatus('1234', PAN);
    expect(r.status).toBe('MANUAL_VERIFICATION_REQUIRED');
    expect(r.errorCode).toBe('CAPTCHA_OR_HTML');
  });
  it('falls back on malformed JSON', async () => {
    mockFetch(json(fx.mufgToken), json('{"d": [unterminated'));
    const r = await a.checkStatus('1234', PAN);
    expect(r.status).toBe('MANUAL_VERIFICATION_REQUIRED');
    expect(r.errorCode).toBe('MALFORMED_RESPONSE');
  });
});

describe('KFintech adapter', () => {
  const k = new KFintechAdapter();
  it('reads the issuer list from the status page script', async () => {
    expect(parseKfintechIssuers(fx.kfintechBundle)).toEqual([
      { clientId: '27626396940', name: 'MUTHOOT MERCANTILE LIMITED NOVEMBER 2026' },
      { clientId: '59226619680', name: 'AJWA PROJECTS LIMITED' },
    ]);
    const fetchFn = mockFetch(new Response(fx.kfintechPage, { status: 200 }), new Response(fx.kfintechBundle, { status: 200 }));
    expect(await k.resolveCompanyId('Ajwa Projects Ltd')).toBe('59226619680');
    expect(String(fetchFn.mock.calls[1][0])).toBe('https://ipostatus.kfintech.com/static/js/main.36045f62.js');
  });
  it('queries the status API with the PAN and issuer in headers, and parses an allotted record', async () => {
    const fetchFn = mockFetch(json(fx.kfintechAllotted));
    const r = await k.checkStatus('59226619680', PAN);
    expect(r).toMatchObject({ status: 'ALLOTTED', sharesAllotted: 78, sharesApplied: 156, applicationNumber: 'KF123' });
    const [url, init] = fetchFn.mock.calls[0];
    expect(String(url)).toBe('https://0uz601ms56.execute-api.ap-south-1.amazonaws.com/prod/api/query?type=pan');
    expect(init.headers).toMatchObject({ reqparam: PAN, client_id: '59226619680' });
  });
  it('parses a not-allotted record', async () => {
    mockFetch(json(fx.kfintechNotAllotted));
    const r = await k.checkStatus('kf1', PAN);
    expect(r.status).toBe('NOT_ALLOTTED');
    expect(r.errorCode).toBeUndefined();
  });
  it('reads 404 as NO_APPLICATION, as the page does', async () => {
    mockFetch(new Response('{"message":"Not Found"}', { status: 404 }));
    const r = await k.checkStatus('kf1', PAN);
    expect(r.status).toBe('NOT_ALLOTTED');
    expect(r.errorCode).toBe('NO_APPLICATION');
  });
  it('falls back on rate limits and server errors', async () => {
    mockFetch(new Response('slow down', { status: 429 }));
    expect((await k.checkStatus('kf1', PAN)).status).toBe('MANUAL_VERIFICATION_REQUIRED');
    mockFetch(new Response(fx.captchaHtml, { status: 200 }));
    expect((await k.checkStatus('kf1', PAN)).errorCode).toBe('CAPTCHA_OR_HTML');
  });
});

describe('Bigshare adapter', () => {
  it('parses an allotted record', async () => {
    mockFetch(json(fx.bigshareAllotted));
    const r = await new BigshareAdapter().checkStatus('bs1', PAN);
    expect(r.status).toBe('ALLOTTED');
    expect(r.sharesAllotted).toBe(78);
  });
  it('treats a "not allotted" message as NOT_ALLOTTED', async () => {
    mockFetch(json(fx.bigshareNotFound));
    expect((await new BigshareAdapter().checkStatus('bs1', PAN)).status).toBe('NOT_ALLOTTED');
  });
  it('treats a "no record found" message as NO_APPLICATION', async () => {
    mockFetch(json({ d: [{ Name: '', Remark: 'No Record Found' }] }));
    const r = await new BigshareAdapter().checkStatus('bs1', PAN);
    expect(r.status).toBe('NOT_ALLOTTED');
    expect(r.errorCode).toBe('NO_APPLICATION');
  });
  it('keeps a "not allotted" message as a plain NOT_ALLOTTED', async () => {
    mockFetch(json({ d: [{ Name: 'X', Remark: 'Not Allotted' }] }));
    expect((await new BigshareAdapter().checkStatus('bs1', PAN)).errorCode).toBeUndefined();
  });
});

describe('Maashitla adapter', () => {
  const m = new MaashitlaAdapter();
  it('finds the company slug in the public directory', async () => {
    const fetchFn = mockFetch(json(fx.maashitlaDirectory), json(fx.maashitlaDirectory));
    expect(await m.resolveCompanyId('Watrana Rentals Ltd.')).toBe('watrana-rentals-limited');
    expect(String(fetchFn.mock.calls[0][0])).toBe('https://api.maashitla.com/api/company-directory');
    expect(await m.resolveCompanyId('Airpro Technology India Ltd.')).toBeNull();
  });
  it('does not match any company when the name has no usable words', async () => {
    mockFetch(json(fx.maashitlaDirectory));
    expect(await m.resolveCompanyId('IPO Limited')).toBeNull();
  });
  it('queries by PAN and parses an allotted record', async () => {
    const fetchFn = mockFetch(json(fx.maashitlaAllotted));
    expect(await m.checkStatus('watrana-rentals-limited', PAN)).toMatchObject({ status: 'ALLOTTED', sharesAllotted: 1000, sharesApplied: 2000 });
    expect(String(fetchFn.mock.calls[0][0])).toBe(
      `https://z1dpqsxxrj.execute-api.ap-south-1.amazonaws.com/prod/check/watrana-rentals-limited?pan=${PAN}`
    );
  });
  it('parses a not-allotted record as a plain NOT_ALLOTTED', async () => {
    mockFetch(json(fx.maashitlaNotAllotted));
    const r = await m.checkStatus('watrana-rentals-limited', PAN);
    expect(r.status).toBe('NOT_ALLOTTED');
    expect(r.errorCode).toBeUndefined();
  });
  it('reads the real empty answer, and 404, as NO_APPLICATION', async () => {
    mockFetch(json(fx.maashitlaNoRecord), new Response('{}', { status: 404 }));
    expect((await m.checkStatus('watrana-rentals-limited', PAN)).errorCode).toBe('NO_APPLICATION');
    expect((await m.checkStatus('watrana-rentals-limited', PAN)).errorCode).toBe('NO_APPLICATION');
  });
  it('falls back to manual verification when the answer is not readable, without leaking the PAN', async () => {
    mockFetch(json({ name: 'TEST HOLDER' }), new Response('down', { status: 503 }), new Error(`connect failed ?pan=${PAN}`));
    for (const code of ['MALFORMED_RESPONSE', 'HTTP_ERROR', 'HTTP_ERROR']) {
      const r = await m.checkStatus('watrana-rentals-limited', PAN);
      expect(r).toMatchObject({ status: 'MANUAL_VERIFICATION_REQUIRED', errorCode: code });
      expect(r.message).not.toContain(PAN);
    }
  });
});

describe('Skyline adapter', () => {
  const s = new SkylineAdapter();
  const html = (body: string, cookie?: string) =>
    new Response(body, { status: 200, headers: { 'Content-Type': 'text/html', ...(cookie ? { 'Set-Cookie': cookie } : {}) } });
  const check = async (result: string) => {
    mockFetch(html(fx.skylineForm), html(result));
    return s.checkStatus('3218', PAN);
  };

  it('finds a company id in the page list, whatever the spacing of the name', async () => {
    mockFetch(html(fx.skylineList), html(fx.skylineList), html(fx.skylineList), html(fx.skylineList), html(fx.skylineList));
    expect(await s.resolveCompanyId('Aten Papers & Foam Ltd')).toBe('2832');
    expect(await s.resolveCompanyId('Ecofuel Systems India Ltd.')).toBe('3218');
    expect(await s.resolveCompanyId('Silky Overseas Limited')).toBe('389');
    expect(await s.resolveCompanyId('Airpro Technology India Ltd.')).toBeNull();
    expect(await s.resolveCompanyId('IPO Limited')).toBeNull();
  });
  it("posts the search with the form's token in the same session", async () => {
    const fetchFn = mockFetch(html(fx.skylineForm, 'PHPSESSID=abc; path=/; HttpOnly'), html(fx.skylineNoRecord));
    await s.checkStatus('3218', PAN);
    expect(Object.fromEntries(new URLSearchParams(fetchFn.mock.calls[0][1].body))).toEqual({ company: '3218' });
    const [url, init] = fetchFn.mock.calls[1];
    expect(String(url)).toBe('https://www.skylinerta.com/display_application.php');
    expect(init.headers.Cookie).toBe('PHPSESSID=abc');
    expect(Object.fromEntries(new URLSearchParams(init.body))).toEqual({
      client_id: '', application_no: '', pan: PAN, csrf_token: 'b6e443479d9e', company: '3218', action: 'search',
    });
  });
  it('reads the real "No record found" page as NO_APPLICATION', async () => {
    expect(await check(fx.skylineNoRecord)).toMatchObject({ status: 'NOT_ALLOTTED', errorCode: 'NO_APPLICATION' });
  });
  it('never reads an expired session as an answer', async () => {
    expect((await check(fx.skylineExpired)).status).toBe('MANUAL_VERIFICATION_REQUIRED');
  });
  it('reads a clear allotted figure from a table with a header row', async () => {
    const r = await check(fx.skylineRecord('<table><tr><th>Name</th><th>Shares Applied</th><th>Shares Allotted</th></tr><tr><td>TEST</td><td>2,000</td><td>1,000</td></tr></table>'));
    expect(r).toMatchObject({ status: 'ALLOTTED', sharesAllotted: 1000, sharesApplied: 2000 });
  });
  it('reads a clear zero from label and value rows', async () => {
    const r = await check(fx.skylineRecord('<table><tr><td>Shares Applied</td><td>2000</td></tr><tr><td>Shares Alloted :</td><td>0</td></tr></table>'));
    expect(r).toMatchObject({ status: 'NOT_ALLOTTED', sharesAllotted: 0, sharesApplied: 2000 });
    expect(r.errorCode).toBeUndefined();
  });
  it.each([
    ['no result at all', ''],
    ['a blank figure', '<table><tr><td>Shares Allotted</td><td></td></tr></table>'],
    ['an amount, not a share count', '<table><tr><td>Allotted Amount</td><td>0</td></tr></table>'],
    ['figures that disagree', '<table><tr><th>Shares Allotted</th></tr><tr><td>0</td></tr><tr><td>1000</td></tr></table>'],
    ['a CAPTCHA', '<div class="g-recaptcha"></div>'],
  ])('sends %s to the deep link', async (_what, result) => {
    expect((await check(fx.skylineRecord(result))).status).toBe('MANUAL_VERIFICATION_REQUIRED');
  });
});

describe('Which registrars the gateway checks automatically', () => {
  const gateway = (directQuery: boolean) => new AllotmentGatewayService({ directQuery, linkWatch: true, redis: {} as never });
  it('covers Maashitla once direct queries are on', () => {
    expect(gateway(true).canQuery('maashitla')).toBe(true);
    expect(gateway(true).canWatchList('maashitla')).toBe(true);
    expect(gateway(false).canQuery('maashitla')).toBe(false);
  });
  it('covers Skyline once direct queries are on', () => {
    expect(gateway(true).canQuery('skyline')).toBe(true);
    expect(gateway(false).canQuery('skyline')).toBe(false);
  });
  it('keeps registrars behind a CAPTCHA or bot rules on the deep link', () => {
    expect(gateway(true).canQuery('purva')).toBe(false);
    expect(gateway(true).canQuery('bigshare')).toBe(false);
  });
});
