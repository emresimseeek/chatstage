export declare function formatBytes(bytes: number): string;
export declare function formatDuration(seconds: number): string;
export declare function messagePreview(msg: Record<string, unknown> | null | undefined, t: (key: string) => string): string;
export declare function prettyJson(value: unknown): string;
export declare function windowStatus(openUntil: number | null | undefined, nowMs: number): 'none' | 'open' | 'closed';
