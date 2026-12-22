import cf from 'cloudfront';

/*
 * Asks for a password before CloudFront serves anything. The store holds, under `auth`, the whole header that
 * a browser sends for the right login: "Basic " and then base64 of "user:password". It is put there by hand.
 * Anything else is refused: no login, a wrong one, nothing stored, or a store that cannot be read.
 *
 * This file is deployed as it is, so it has to keep to what CloudFront's JavaScript runtime 2.0 knows.
 */
// eslint-disable-next-line no-unused-vars -- CloudFront calls it by this name
async function handler(event) {
  const given = event.request.headers.authorization;
  try {
    const right = await cf.kvs().get('auth');
    if (/^Basic \S+$/.test(right) && given && given.value === right) return event.request;
  } catch (unreadable) {
    void unreadable; // refused below
  }
  // Every header is set here, because the distribution's own may not be added to an answer made at this point.
  return {
    statusCode: 401,
    statusDescription: 'Unauthorized',
    headers: {
      'www-authenticate': { value: 'Basic realm="Motorway signs staging", charset="UTF-8"' },
      'cache-control': { value: 'no-store' },
      'content-type': { value: 'text/plain; charset=utf-8' },
      'x-robots-tag': { value: 'noindex' },
    },
    body: 'This test site needs a password.',
  };
}
