'use client';

import { CalendarDays, Clock3 } from 'lucide-react';

type Props = {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  hint?: string;
  id?: string;
};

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

export function AppointmentDateTimePicker({
  value,
  onChange,
  label = 'Appointment date and time',
  hint = 'Choose a future date and a clinic time. The clinic will confirm the booking.',
  id = 'appointment',
}: Props) {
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

  function update(nextDate: string, nextTime: string) {
    if (!nextDate && !nextTime) {
      onChange('');
      return;
    }
    onChange(`${nextDate}T${nextTime}`);
  }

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
          <input id={`${id}-time`} type="time" step={1800} min={minTime} value={timeValue} onChange={(event) => update(dateValue, event.target.value)} />
        </label>
      </div>
      {summary ? <p className="appointment-picker-summary"><CalendarDays size={15} /> Selected: <strong>{summary}</strong></p> :
        <p className="appointment-picker-hint">{hint}</p>}
      {dateValue && timeValue && !valid && <p className="appointment-picker-error" role="alert">Choose a date and time in the future.</p>}
    </fieldset>
  );
}
