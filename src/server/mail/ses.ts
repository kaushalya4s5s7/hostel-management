import "server-only";
import { SendEmailCommand, SESv2Client } from "@aws-sdk/client-sesv2";
import type { Mailer } from "./message";

/** ADR-015: everything runs in ap-south-1. Becomes `AWS_REGION` when storage needs it (feature 3). */
const SES_REGION = "ap-south-1";

/** The part of the SES client this backend uses, so tests can pass a fake. */
export type SesClient = Pick<SESv2Client, "send">;

/**
 * Sends through Amazon SES v2 `SendEmail` from `MAIL_FROM` (ADR-015, AC17). Credentials come
 * from the runtime's role (the Amplify compute role in production); none are configured here.
 */
export function createSesMailer(options: {
  from: string;
  client?: SesClient;
  /** `SES_CONFIGURATION_SET`: events of tagged mail go to SNS (ADR-027). */
  configurationSet?: string;
}): Mailer {
  const client = options.client ?? new SESv2Client({ region: SES_REGION });
  return {
    async send(message) {
      const result = await client.send(
        new SendEmailCommand({
          FromEmailAddress: options.from,
          ...(options.configurationSet && message.tags
            ? {
                ConfigurationSetName: options.configurationSet,
                EmailTags: [
                  { Name: "org", Value: message.tags.org },
                  { Name: "delivery", Value: message.tags.delivery },
                ],
              }
            : {}),
          Destination: { ToAddresses: [message.to] },
          Content: {
            Simple: {
              Subject: { Data: message.subject, Charset: "UTF-8" },
              Body: {
                Text: { Data: message.text, Charset: "UTF-8" },
                ...(message.html ? { Html: { Data: message.html, Charset: "UTF-8" } } : {}),
              },
            },
          },
        }),
      );
      return result.MessageId;
    },
  };
}
