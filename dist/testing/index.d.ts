export type FakeStep = {
    reply: string;
    delayMs?: number;
} | {
    http: number;
    code?: string;
    message?: string;
    headers?: Record<string, string>;
    delayMs?: number;
} | {
    hang: true;
} | {
    sseError: {
        code: string;
        message: string;
    };
};
export interface RecordedRequest {
    n: number;
    method: string;
    path: string;
    headers: Record<string, string>;
    hasBearer: boolean;
    body: any;
}
export interface FakeMgate {
    url: string;
    requests: RecordedRequest[];
    close(): Promise<void>;
}
export declare function startFakeMgate(script: FakeStep[] | ((req: RecordedRequest, n: number) => FakeStep)): Promise<FakeMgate>;
/** The request contract of mgate-client (spec 2026-12-10-mgate-client-design.md): throws when a recorded request breaks it. */
export declare function assertContractRequest(req: RecordedRequest, expect?: {
    kind?: 'one-user-message' | 'passthrough';
}): void;
