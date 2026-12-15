import Forge, { fields } from "./dist/index.js";
import "dotenv/config"

const app = new Forge({
  systemEmailSender: process.env.SYSTEM_EMAIL_SENDER,
  resendAPIKey: process.env.RESEND_API_KEY,
  builtinConfig: {
    email: {
      companyAddress: "Pakistan Peshawar",
      companyName: "Stark Labs",
      companyUrl: "https://forge.musastark.com",
      supportEmail: "https://youtube.com",
      unsubscribeUrl: "https://github.com/Musa-Stark",
    },
  },
  mongoDBURI: process.env.MONGODB_URI,
  isOffline: false,
  collections: [
    {
      route: "emails",
      type: "crud",
      model: "Email",
      schema: {
        name: fields.optionalString,
      },
      routes: [
        {
          handler: "readAll",
          method: "get",
          path: "/",
          auth: "public",
          actions: {
            after: [
              {
                emailAction: {
                  from: "system-email-sender",
                  to: "musa.fullstack08@gmail.com",
                  type: "template",
                  subject: "Testing Email",
                  template: {
                    name: "new-message",
                    newMessage: {
                      messagePreview:
                        "This message is for email functionality testing purpose.",
                      messageUrl: "https://forge.musastark.com",
                      senderName: "Musa Stark",
                      userEmail: async () => {
                        return "musa.fullstack08@gmail.com";
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      ],
    },
  ],
});

await app.start();
