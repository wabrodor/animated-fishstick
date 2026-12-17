'use client';

import { useState } from 'react';

const COUNTRY_CODES = [
  { country: 'India', code: '+91' },
  { country: 'United Arab Emirates', code: '+971' },
  { country: 'Saudi Arabia', code: '+966' },
  { country: 'Qatar', code: '+974' },
  { country: 'Oman', code: '+968' },
  { country: 'Kuwait', code: '+965' },
  { country: 'Bahrain', code: '+973' },
  { country: 'United Kingdom', code: '+44' },
  { country: 'United States', code: '+1' },
  { country: 'Canada', code: '+1' },
  { country: 'Australia', code: '+61' },
  { country: 'Singapore', code: '+65' },
  { country: 'Malaysia', code: '+60' },
  { country: 'Sri Lanka', code: '+94' },
  { country: 'Nepal', code: '+977' },
  { country: 'Bangladesh', code: '+880' },
  { country: 'Pakistan', code: '+92' },
  { country: 'South Africa', code: '+27' },
  { country: 'Germany', code: '+49' },
  { country: 'France', code: '+33' },
  { country: 'Italy', code: '+39' },
  { country: 'Ireland', code: '+353' },
  { country: 'New Zealand', code: '+64' },
  { country: 'Japan', code: '+81' },
  { country: 'China', code: '+86' },
  { country: 'Thailand', code: '+66' },
  { country: 'Indonesia', code: '+62' },
  { country: 'Philippines', code: '+63' },
  { country: 'Nigeria', code: '+234' },
  { country: 'Kenya', code: '+254' },
] as const;

function splitPhone(value: string) {
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) {
    const match = [...COUNTRY_CODES]
      .sort((a, b) => b.code.length - a.code.length)
      .find((item) => digits.startsWith(item.code.slice(1)));
    if (match) return { code: match.code, national: digits.slice(match.code.length - 1) };
  }
  const national = digits.startsWith('0') ? digits.replace(/^0+/, '') : digits;
  if (national.startsWith('91') && national.length > 10) return { code: '+91', national: national.slice(2) };
  return { code: '+91', national };
}

function toE164(code: string, national: string) {
  const digits = national.replace(/\D/g, '').replace(/^0+/, '');
  return digits ? `${code}${digits}` : '';
}

export function normalizePhoneInput(value: string) {
  const split = splitPhone(value);
  return toE164(split.code, split.national);
}

export function CountryPhoneInput({
  label,
  value,
  onChange,
  required = false,
  placeholder = 'Enter phone number',
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  placeholder?: string;
  disabled?: boolean;
}) {
  const [initial] = useState(() => splitPhone(value));
  const [countryCode, setCountryCode] = useState(initial.code);
  const [nationalNumber, setNationalNumber] = useState(initial.national);

  function update(code: string, national: string) {
    setCountryCode(code);
    setNationalNumber(national);
    onChange(toE164(code, national));
  }

  return (
    <label className="field country-phone-field">
      <span>{label}{required ? ' *' : ''}</span>
      <div className="country-phone-control">
        <select
          aria-label={`${label} country code`}
          value={countryCode}
          disabled={disabled}
          onChange={(event) => update(event.target.value, nationalNumber)}
        >
          {COUNTRY_CODES.map((item) => (
            <option key={`${item.country}-${item.code}`} value={item.code}>
              {item.country} ({item.code})
            </option>
          ))}
        </select>
        <input
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          value={nationalNumber}
          disabled={disabled}
          required={required}
          placeholder={placeholder}
          onChange={(event) => update(countryCode, event.target.value)}
        />
      </div>
    </label>
  );
}
