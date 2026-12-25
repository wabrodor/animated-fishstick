'use client';

import { useState } from 'react';
import { CalendarDays, Clock3 } from 'lucide-react';

type Props = {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  hint?: string;
  id?: string;
};

const QUICK_SLOTS = [
  '09:00', '09:30', '10:00', '10:30', '11:00', '11:30',
  '14:00', '14:30', '15:00', '16:00', '17:00',
] as const;

const CLOCK_NUMBERS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;

export function isValidFutureAppointment(value: string) {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.getTime() > Date.now();
}

function localDateString(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function localTimeString(date: Date) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatSlotLabel(hhmm: string) {
  const [h, m] = hhmm.split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 || 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${period}`;
}

export function AppointmentDateTimePicker({
  value,
  onChange,
  label = 'Appointment date and time',
  hint = 'Choose a future date and a clinic time. The clinic will confirm the booking.',
  id = 'appointment',
}: Props) {
  const [clockMode, setClockMode] = useState<'hour' | 'minute'>('hour');
  const [dateValue = '', timeValue = ''] = value.split('T');
  const today = localDateString(new Date());
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrow = localDateString(tomorrowDate);
  const minTime = dateValue === today ? localTimeString(new Date()) : undefined;
  const selected = dateValue && timeValue ? new Date(`${dateValue}T${timeValue}`) : null;
  const valid = Boolean(selected && isValidFutureAppointment(value));
  const summary = valid && selected
    ? selected.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '';

  const [rawHour, rawMinute] = timeValue ? timeValue.split(':').map(Number) : [10, 0];
  const currentPeriod: 'AM' | 'PM' = rawHour >= 12 ? 'PM' : 'AM';
  const currentHour12 = rawHour % 12 || 12;
  const currentMinute = Number.isFinite(rawMinute) ? rawMinute : 0;

  function update(nextDate: string, nextTime: string) {
    if (!nextDate && !nextTime) {
      onChange('');
      return;
    }
    onChange(`${nextDate || today}T${nextTime}`);
  }

  function setClockParts(hour12: number, minute: number, period: 'AM' | 'PM') {
    let h24 = hour12 % 12;
    if (period === 'PM') h24 += 12;
    const nextTime = `${String(h24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    update(dateValue || today, nextTime);
  }

  const handAngle = clockMode === 'hour'
    ? (currentHour12 % 12) * 30
    : currentMinute * 6;

  return (
    <fieldset className="appointment-picker">
      <legend>{label}</legend>
      <div className="appointment-picker-shortcuts" aria-label="Quick date selection">
        <button type="button" className={dateValue === today ? 'active' : ''} onClick={() => update(today, timeValue)}>Today</button>
        <button type="button" className={dateValue === tomorrow ? 'active' : ''} onClick={() => update(tomorrow, timeValue)}>Tomorrow</button>
      </div>
      <div className="appointment-picker-fields">
        <label htmlFor={`${id}-date`}><span><CalendarDays size={15} /> Date</span>
          <input id={`${id}-date`} type="date" min={today} value={dateValue} onChange={(event) => update(event.target.value, timeValue)} />
        </label>
        <label htmlFor={`${id}-time`}><span><Clock3 size={15} /> Time</span>
          <input id={`${id}-time`} type="time" step={300} min={minTime} value={timeValue} onChange={(event) => update(dateValue, event.target.value)} />
        </label>
      </div>

      <div className="appointment-clock-panel">
        <div className="appointment-clock-widget" aria-label="Clock time selector">
          <div className="appointment-clock-readout">
            <div className="appointment-clock-digits">
              <button type="button" className={clockMode === 'hour' ? 'active' : ''} onClick={() => setClockMode('hour')}>
                {String(currentHour12).padStart(2, '0')}
              </button>
              <span>:</span>
              <button type="button" className={clockMode === 'minute' ? 'active' : ''} onClick={() => setClockMode('minute')}>
                {String(currentMinute).padStart(2, '0')}
              </button>
            </div>
            <div className="appointment-clock-ampm">
              <button type="button" className={currentPeriod === 'AM' ? 'active' : ''} onClick={() => setClockParts(currentHour12, currentMinute, 'AM')}>AM</button>
              <button type="button" className={currentPeriod === 'PM' ? 'active' : ''} onClick={() => setClockParts(currentHour12, currentMinute, 'PM')}>PM</button>
            </div>
          </div>

          <div className="appointment-clock-face" role="group" aria-label={clockMode === 'hour' ? 'Select hour' : 'Select minute'}>
            <div className="appointment-clock-center" />
            <div className="appointment-clock-hand" style={{ transform: `rotate(${handAngle}deg)` }} />
            {CLOCK_NUMBERS.map((num, idx) => {
              const angleRad = ((idx * 30) - 90) * (Math.PI / 180);
              const x = 50 + 38 * Math.cos(angleRad);
              const y = 50 + 38 * Math.sin(angleRad);
              const val = clockMode === 'hour' ? num : (idx * 5) % 60;
              const isSelected = clockMode === 'hour' ? currentHour12 === num : currentMinute === val;
              return (
                <button
                  key={num}
                  type="button"
                  className={`appointment-clock-num${isSelected ? ' selected' : ''}`}
                  style={{ left: `${x}%`, top: `${y}%` }}
                  onClick={() => {
                    if (clockMode === 'hour') {
                      setClockParts(num, currentMinute, currentPeriod);
                      setClockMode('minute');
                    } else {
                      setClockParts(currentHour12, val, currentPeriod);
                    }
                  }}
                >
                  {clockMode === 'hour' ? num : String(val).padStart(2, '0')}
                </button>
              );
            })}
          </div>
        </div>

        <div className="appointment-slots-wrap">
          <span className="appointment-slots-title">Quick clinic slots</span>
          <div className="appointment-slots-grid">
            {QUICK_SLOTS.map((slot) => {
              const isPastToday = Boolean(minTime && slot <= minTime);
              return (
                <button
                  key={slot}
                  type="button"
                  disabled={isPastToday}
                  className={`appointment-slot-btn${timeValue === slot ? ' active' : ''}`}
                  onClick={() => update(dateValue || today, slot)}
                >
                  {formatSlotLabel(slot)}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {summary ? <p className="appointment-picker-summary"><CalendarDays size={15} /> Selected: <strong>{summary}</strong></p> :
        <p className="appointment-picker-hint">{hint}</p>}
      {dateValue && timeValue && !valid && <p className="appointment-picker-error" role="alert">Choose a date and time in the future.</p>}
    </fieldset>
  );
}
