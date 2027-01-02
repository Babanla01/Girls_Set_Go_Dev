/**
 * eicar.ts
 * ---------------------------------------------------------------------------
 * The EICAR test string: a harmless text that every antivirus program agrees to treat as a virus,
 * so scanning can be tested without touching real malware. Saved in a file (for example
 * eicar.txt) and uploaded, it must be REFUSED once scanning is on. It is used by the setup check
 * (`npm run scan:check`) and by the tests.
 */
export const EICAR_TEST_STRING = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
