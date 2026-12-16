import './globals.css';
import { Inter } from 'next/font/google';
import type { MetaData, Viewport } from 'next';

const inter = Inter({ subsets: ['latin']});

export const metadata:Metadata = {
  title: 'Apex ISP - Admin Portal', 
  description:
  'Apex ISP Admin Portal: customers, zones, M-Pesa payments, billing(16% VAT), RADIUS/MikroTik, tickets, NOC and NAT/SNAT tracing.',

};


export const viewport: Viewport = {
  width: 'device-width',
  initialscale: 1,
  themeColor: '#0f172a',
};

export default function RootLayout({ 
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className={inter.className}>
        {children}
      </body>
    </html>
  );
}