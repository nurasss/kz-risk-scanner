import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ReportView } from '@/components/ReportView';
import { getOperatorInfo } from '@/lib/operator';
import { getReportByToken } from '@/lib/report';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Отчёт о проверке сайта',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default async function ReportPage({ params }: { params: { token: string } }) {
  const report = await getReportByToken(params.token);
  if (!report) {
    notFound();
  }
  return <ReportView initialReport={report} operator={getOperatorInfo()} />;
}
