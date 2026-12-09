export function checkDigit(s: string): string;
export function parseMRZ(text: string): null | { format: string; type: 'id' | 'passport'; country: string; number: string; documentNumber: string; birthDate: string | null; sex: string; expiryDate: string | null; nationality: string; surname: string; given: string; checks: Record<string, boolean>; valid: boolean };
export function sameName(a: string, b: string): boolean;
