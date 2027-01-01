import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

export interface Mailer {
  sendVerificationEmail(to: string, token: string): Promise<void>;
  sendPasswordResetEmail(to: string, token: string): Promise<void>;
}

export interface SmtpConfig {
  host: string;
  port: number;
  from: string;
}

export class SmtpMailer implements Mailer {
  private readonly transporter: Transporter;
  private readonly from: string;

  constructor(config: SmtpConfig) {
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: false,
    });
    this.from = config.from;
  }

  async sendVerificationEmail(to: string, token: string): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to,
      subject: 'Verify your SupportFlow email',
      text: `Use this token to verify your email: ${token}\n`,
    });
  }

  async sendPasswordResetEmail(to: string, token: string): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to,
      subject: 'Reset your SupportFlow password',
      text: `Use this token to reset your password: ${token}\n`,
    });
  }
}