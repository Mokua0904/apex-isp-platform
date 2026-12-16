import './globals.css';
import { Inter } from 'next/font/google';
import type { Metadata, Viewport } from 'next';

const inter = Inter({ subsets: ['latin']});

export const  metadata: Metadata = {
  title: 'Apex ISP - Customer Portal',
  description:
  'Apex ISP Customer Portal: View your plan, Expiry, pay via M-Pesa, download receipts, check connection and raise support tickets.',
};

export const Viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#1d4ed8',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang= "en">
      <body className={inter.className}>
        {children}
      </body>
    </html>
  );
}
