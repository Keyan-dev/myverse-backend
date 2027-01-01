export interface EmailSender {
  sendOtp(email: string, code: string, expiresInMinutes: number): Promise<void>;
}

export function createResendEmailSender(apiKey: string, fromEmail: string): EmailSender {
  return {
    async sendOtp(email: string, code: string, expiresInMinutes: number) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [email],
          subject: 'Your MyVerse sign-in code',
          text: `Your MyVerse one-time sign-in code is: ${code}\n\nThis code expires in ${expiresInMinutes} minutes. If you did not request it, ignore this email.`,
        }),
      });

      if (!res.ok) {
        throw new Error(`Email OTP delivery failed with HTTP ${res.status}`);
      }
    },
  };
}
