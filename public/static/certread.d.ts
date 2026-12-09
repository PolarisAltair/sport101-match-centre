export function findDates(text: string): { date: string; at: number; text: string }[];
export function readCertificate(text: string, profileName?: string): { name: string; qualification: string; issuedOn: string | null; expiresOn: string | null; expiryFrom: string | null; nameMatches: boolean | null; worldRugby: boolean };
