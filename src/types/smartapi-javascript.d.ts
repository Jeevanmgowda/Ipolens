declare module 'smartapi-javascript' {
  /** Session and profile payloads are passed through without being read field by field here. */
  export type SmartResponse = Record<string, unknown>;

  /** A tick frame (LTP mode): prices are in paise. */
  export interface SmartTick {
    token?: string | number;
    last_traded_price?: number | string;
    [field: string]: unknown;
  }

  export class SmartConnect {
    constructor(config: { api_key: string });
    generateSession(clientCode: string, password: string, totp: string): Promise<SmartResponse>;
    getProfile(): Promise<SmartResponse>;
  }

  export class SmartWebSocketV2 {
    constructor(config: {
      jwttoken: string;
      apikey: string;
      clientcode: string;
      feedtype: string;
    });
    connect(): Promise<void>;
    fetchData(params: {
      correlationID: string;
      action: number;
      mode: number;
      exchangeType: number;
      tokens: string[];
    }): void;
    on(event: 'tick' | 'error' | 'close', callback: (data: SmartTick) => void): void;
    close(): void;
  }
}
