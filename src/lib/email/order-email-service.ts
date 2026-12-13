import { OrderRequest } from "@/types/order";
import { CustomPrintRequest } from "@/types/custom-print";
import { ContactEnquiry } from "@/types/admin";
import { issueCustomerDownloadAuthorization } from "@/lib/storage/r2-authorizations";

/**
 * Transactional Email Notification Service
 * Dispatches emails via Resend REST API when RESEND_API_KEY is configured.
 * Truthfully reports delivery status — never claims delivered unless provider returns 2xx + id.
 */

export interface EmailDispatchResult {
  sentToCustomer: boolean;
  sentToTeam: boolean;
  provider: "smtp" | "resend" | "unconfigured";
  status: "delivered" | "unconfigured" | "failed";
  notes: string;
}

async function sendViaResend(
  apiKey: string,
  from: string,
  to: string,
  subject: string,
  text: string
): Promise<boolean> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      text,
    }),
  });

  if (!res.ok) {
    console.warn(`[Email Service] Resend API returned HTTP ${res.status}`);
    return false;
  }

  const data = (await res.json()) as { id?: string };
  return Boolean(data?.id);
}

async function dispatchCustomerAndTeamEmails(params: {
  referenceLabel: string;
  customerEmail: string;
  customerSubject: string;
  customerText: string;
  teamSubject: string;
  teamText: string;
  simulationSummary: string;
}): Promise<EmailDispatchResult> {
  const businessEmail =
    process.env.NOTIFICATION_EMAIL || process.env.BUSINESS_EMAIL;
  const fromAddress =
    process.env.RESEND_FROM_EMAIL;

  const smtpHost = process.env.SMTP_HOST;
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  const resendApiKey = process.env.RESEND_API_KEY;

  if (resendApiKey && fromAddress && businessEmail && process.env.APP_DEPLOYMENT_ENV !== "staging") {
    try {
      const [sentToCustomer, sentToTeam] = await Promise.all([
        sendViaResend(
          resendApiKey,
          fromAddress,
          params.customerEmail,
          params.customerSubject,
          params.customerText
        ),
        sendViaResend(
          resendApiKey,
          fromAddress,
          businessEmail,
          params.teamSubject,
          params.teamText
        ),
      ]);

      if (sentToCustomer && sentToTeam) {
        return {
          sentToCustomer: true,
          sentToTeam: true,
          provider: "resend",
          status: "delivered",
          notes: "Confirmation and workshop alert delivered via Resend.",
        };
      }

      if (sentToCustomer || sentToTeam) {
        return {
          sentToCustomer,
          sentToTeam,
          provider: "resend",
          status: "failed",
          notes: "Partial email delivery failure via Resend.",
        };
      }

      return {
        sentToCustomer: false,
        sentToTeam: false,
        provider: "resend",
        status: "failed",
        notes: "Resend API rejected email dispatch.",
      };
    } catch (err) {
      console.error(
        "[Email Service] Resend dispatch error:",
        err instanceof Error ? err.message : "Unknown error"
      );
      return {
        sentToCustomer: false,
        sentToTeam: false,
        provider: "resend",
        status: "failed",
        notes: "Resend API request failed during dispatch.",
      };
    }
  }

  if (smtpHost && smtpUser && smtpPass) {
    console.warn(
      `[Email Service] SMTP env vars detected for ${params.referenceLabel}, but no SMTP transport is active in runtime.`
    );
    return {
      sentToCustomer: false,
      sentToTeam: false,
      provider: "unconfigured",
      status: "unconfigured",
      notes:
        "SMTP credentials detected, but SMTP transport is not installed in runtime. Configure RESEND_API_KEY for live delivery.",
    };
  }

  console.log("-----------------------------------------------------------------");
  console.log(`[Email Simulation - Credentials Not Configured] ${params.referenceLabel}`);
  console.log(params.simulationSummary);
  console.log("NOTE: Email provider is not configured; persisted to database without external email dispatch.");
  console.log("-----------------------------------------------------------------");

  return {
    sentToCustomer: false,
    sentToTeam: false,
    provider: "unconfigured",
    status: "unconfigured",
    notes: "Email provider not configured. Persisted to database without external email dispatch.",
  };
}

export async function sendOrderRequestEmails(
  order: OrderRequest
): Promise<EmailDispatchResult> {
  const orderItemsSummary = order.items
    .map(
      (item, idx) =>
        `${idx + 1}. ${item.name} (${item.selectedColor || "Standard Finish"}) x ${
          item.quantity
        } — ₹${(item.unitPrice * item.quantity).toLocaleString("en-IN")}`
    )
    .join("\n");

  const customerText = `
Hello ${order.customer.fullName},

Thank you for your order request with NewtronLabs (3D Printing Wallah)!

We have received your enquiry (Ref: ${order.orderId}).
Please note that NO online payment was collected. Our workshop engineering team will review the items below, inspect filament stock and batch print scheduling, and contact you via ${order.customer.preferredContactMethod.toUpperCase()} at ${
    order.customer.phone
  } or this email within 24 hours.

ORDER REQUEST SUMMARY
-------------------------------------------------------
Reference ID:       ${order.orderId}
Submitted Date:     ${new Date(order.createdAt).toLocaleString("en-IN")}
Estimated Subtotal: ₹${order.estimatedSubtotal.toLocaleString("en-IN")}
Status:             ${order.status}

REQUESTED ITEMS:
${orderItemsSummary}

DELIVERY DESTINATION:
${order.customer.fullName}
${order.customer.deliveryAddress}
${order.customer.city}, ${order.customer.state} - ${order.customer.pinCode}
Phone: ${order.customer.phone}

Warm regards,
NewtronLabs 3D Printing Workshop
`.trim();

  const teamText = `
New Order Request Received: ${order.orderId}
Customer: ${order.customer.fullName} (${order.customer.email}, ${order.customer.phone})
Preferred Contact: ${order.customer.preferredContactMethod.toUpperCase()}
Estimated Subtotal: ₹${order.estimatedSubtotal.toLocaleString("en-IN")} (${order.totalQuantity} units)

Items:
${orderItemsSummary}
`.trim();

  return dispatchCustomerAndTeamEmails({
    referenceLabel: `Order Ref: ${order.orderId}`,
    customerEmail: order.customer.email,
    customerSubject: `Order Request Received (${order.orderId}) — 3D Printing Wallah`,
    customerText,
    teamSubject: `[Workshop Alert] New Order Request ${order.orderId}`,
    teamText,
    simulationSummary: `Items count: ${order.items.length}, Subtotal: ₹${order.estimatedSubtotal}`,
  });
}

export async function sendCustomPrintEmails(
  request: CustomPrintRequest
): Promise<EmailDispatchResult> {
  const accessToken = request.modelFile.storageKey
    ? await issueCustomerDownloadAuthorization(request.referenceId, request.customer.email)
    : null;
  const downloadLink = accessToken
    ? `${(process.env.NEXT_PUBLIC_APP_URL || "https://3dprintingwallah.com").replace(/\/$/, "")}/api/custom-print-requests/${encodeURIComponent(request.referenceId)}/file?access=${encodeURIComponent(accessToken)}&download=1`
    : null;
  const customerText = `
Hello ${request.customer.fullName},

Thank you for submitting your custom 3D printing request with NewtronLabs (3D Printing Wallah)!

Your reference ID is: ${request.referenceId}
Model file recorded: ${request.modelFile.name} (${request.modelFile.formattedSize})
Technology: ${request.requirements.technology.toUpperCase()}
Material: ${request.requirements.material}
Color / Finish: ${request.requirements.color} / ${request.requirements.surfaceFinish}
Quantity: ${request.requirements.quantity}

Our engineering team will inspect your specifications and reach out within 24 hours with feasibility feedback and an official quotation.
${downloadLink ? `\nSecure model download (link expires in 30 days):\n${downloadLink}\n` : ""}

Warm regards,
NewtronLabs 3D Printing Workshop
`.trim();

  const teamText = `
New Custom 3D Print Request: ${request.referenceId}
Customer: ${request.customer.fullName} (${request.customer.email}, ${request.customer.phone})
File: ${request.modelFile.name} (${request.modelFile.formattedSize}, ${request.modelFile.extension})
Requirements: ${request.requirements.technology} | ${request.requirements.material} | Qty ${request.requirements.quantity}
`.trim();

  return dispatchCustomerAndTeamEmails({
    referenceLabel: `Custom Print Ref: ${request.referenceId}`,
    customerEmail: request.customer.email,
    customerSubject: `Custom Print Request Received (${request.referenceId}) — 3D Printing Wallah`,
    customerText,
    teamSubject: `[Workshop Alert] Custom 3D Print Request ${request.referenceId}`,
    teamText,
    simulationSummary: `File: ${request.modelFile.name}, Qty: ${request.requirements.quantity}`,
  });
}

export async function sendContactEnquiryEmails(
  enquiry: ContactEnquiry
): Promise<EmailDispatchResult> {
  const customerText = `
Hello ${enquiry.customerName},

Thank you for contacting NewtronLabs (3D Printing Wallah)!

We have logged your message under reference ID: ${enquiry.id}
Subject: ${enquiry.subject}

Our team reviews enquiries daily and will respond directly to this email address.

Warm regards,
NewtronLabs 3D Printing Workshop
`.trim();

  const teamText = `
New Contact Enquiry: ${enquiry.id}
From: ${enquiry.customerName} (${enquiry.email}${enquiry.phone ? `, ${enquiry.phone}` : ""})
Subject: ${enquiry.subject}

Message:
${enquiry.message}
`.trim();

  return dispatchCustomerAndTeamEmails({
    referenceLabel: `Enquiry Ref: ${enquiry.id}`,
    customerEmail: enquiry.email,
    customerSubject: `We received your enquiry (${enquiry.id}) — 3D Printing Wallah`,
    customerText,
    teamSubject: `[Contact Inbox] ${enquiry.subject} (${enquiry.id})`,
    teamText,
    simulationSummary: `Subject length: ${enquiry.subject.length}, Status: ${enquiry.status}`,
  });
}
