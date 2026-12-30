'use client';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Suspense } from 'react';
import { HrPanel } from './HrPanel';

function View() {
  const id = useSearchParams().get('id');
  return (
    <div className="max-w-3xl space-y-4">
      <Link href="/employees" className="text-sm text-emerald-800">Back to employees</Link>
      <h1 className="text-2xl font-semibold">Employee record</h1>
      {id ? <HrPanel employeeId={id} manage /> : <p>No employee chosen.</p>}
    </div>
  );
}
export function EmployeeRecord() { return <Suspense fallback={<p>Loading…</p>}><View /></Suspense>; }
