/** Raised before any network call when a request is not on the allowlist. */
export class EndpointNotAllowedError extends Error {
  constructor(
    public readonly method: string,
    public readonly path: string,
  ) {
    super(`Blocked by GridWatch allowlist: ${method} ${path}`);
    this.name = 'EndpointNotAllowedError';
  }
}

/** A Pionex business or HTTP error, in plain words where we know the code. */
export class PionexError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus: number,
    public readonly raw: string,
  ) {
    super(message);
    this.name = 'PionexError';
  }

  get isPermissionDenied(): boolean {
    return this.code === 'PERMISSION_DENIED' || this.httpStatus === 403;
  }

  get isAuthError(): boolean {
    return [
      'APIKEY_LOST',
      'SIGNATURE_LOST',
      'INVALIE_APIKEY',
      'INVALID_APIKEY',
      'INVALID_SIGNATURE',
      'APIKEY_EXPIRED',
    ].includes(this.code);
  }

  get isIpNotWhitelisted(): boolean {
    return this.code === 'IP_NOT_WHITELISTED';
  }

  get isRateLimited(): boolean {
    return this.httpStatus === 429;
  }
}

const PLAIN: Record<string, string> = {
  APIKEY_LOST: 'The API key is missing.',
  SIGNATURE_LOST: 'The request signature is missing.',
  IP_NOT_WHITELISTED:
    "This key only works from whitelisted IP addresses, and this device's IP is not on the list.",
  INVALIE_APIKEY: 'Pionex does not recognise this API key.',
  INVALID_APIKEY: 'Pionex does not recognise this API key.',
  INVALID_SIGNATURE: 'The secret does not match this API key.',
  APIKEY_EXPIRED: 'This API key has expired. Create a new one in Pionex.',
  INVALID_TIMESTAMP: "This device's clock is off by more than 20 seconds. Turn on automatic time.",
  PERMISSION_DENIED: 'This key does not have the permission needed for that.',
  BOT_INTERNAL_ERROR: 'Pionex had an internal error. Try again shortly.',
  P_TRADING_BOT_INVALID_TRIGGER_PRICE_PARAM: 'That trigger price is on the wrong side of the current price.',
  ORDER_NOT_RUNNING: 'The bot is not running, so it cannot be paused.',
  ORDER_NOT_PAUSED: 'The bot is not paused, so it cannot be resumed.',
  FORBIDDEN_COPY_BOT_SUBORDER: 'Copy-trading sub-bots cannot be paused through the API.',
  FORBIDDEN_FULLY_HEDGING: 'Fully hedged bots cannot be paused through the API.',
};

export function plainMessage(code: string, fallback: string): string {
  return PLAIN[code] ?? fallback;
}
