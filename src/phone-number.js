export function normalizePhoneNumber(value, callingCode) {
  const input = String(value ?? '').trim();
  const digits = input.replace(/\D/g, '');
  const callingDigits = String(callingCode ?? '').replace(/\D/g, '');
  const normalized = input.startsWith('+')
    ? `+${digits}`
    : `+${callingDigits}${digits.replace(/^0+/, '')}`;

  return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
}
