import type { TranslationMap } from "../lib/types.ts";
import { en } from "./en.ts";

const identity = en.profilePage.identity;

const enProfile = {
  profilePage: {
    discord: {
      title: "Discord account",
      description:
        "Connect your Discord identity to this profile. Your existing permissions and channel access rules still apply.",
      unavailable: "Discord account linking isn’t configured. Ask an admin to enable it.",
      gatewayAccount: "Discord account",
      connect: "Connect Discord",
      connectShort: "Connect",
      disconnect: "Disconnect",
      verified: "Verified",
      notConnected: "Not connected",
      waiting: "Waiting for Discord…",
      continue: "Continue in Discord",
      reconnect: "Reconnect to manage your Discord account.",
      startFailed: "Couldn’t start Discord sign-in. Try again.",
      incomplete: "Couldn’t complete Discord sign-in. Try again.",
    },
    openclawId: {
      title: "OpenClaw ID",
      notLinked: "Not linked",
      unavailable: "Link over a personal sign-in, such as Tailscale",
      loadFailed: "Couldn’t load your OpenClaw ID link.",
      link: "Link OpenClaw ID",
      linkShort: "Link",
      unlink: "Unlink",
      ownerOf: "{email} · Owner of {claw}",
      linkedElsewhere:
        "This OpenClaw ID is already linked to another profile. Unlink it from that profile first. If both profiles belong to you, an admin can merge them instead.",
      profileLinked:
        "This profile is already linked to an OpenClaw ID. Unlink it first to link another.",
      failed: "Couldn’t update the OpenClaw ID link. Try again.",
    },
    email: {
      title: "Email accounts",
      description:
        "Search and read connected mailboxes. Sending from chat requires approval each time. Scheduled tasks can send without approval.",
      add: "Add email",
      edit: "Edit",
      empty: "No email accounts connected",
      connected: "Configured",
      address: "Email address",
      password: "Password or app password",
      username: "Username",
      from: "From address",
      customFrom: "Custom sender address (requires support from your email provider)",
      smtpGreetingTimeout:
        "Timed out waiting for the server greeting before sign-in. Check your network, VPN or proxy and the SMTP port and security settings.",
      smtpModeError:
        "Check the SMTP security setting. Most providers use STARTTLS on port 587 and SSL/TLS on port 465.",
      mailNetworkError: "Connection interrupted. Check your network, VPN or proxy and try again.",
      imapHost: "IMAP host (SSL/TLS)",
      imapPort: "IMAP port",
      smtpHost: "SMTP host",
      smtpPort: "SMTP port",
      smtpSecurity: "SMTP security",
      saveSentCopy: "Save a copy in Sent",
      saveSentCopyDescription:
        "After SMTP accepts the message, archive the same message in this account’s Sent mailbox.",
      sentMailbox: "Sent mailbox override",
      sentMailboxPlaceholder: "Auto-detect standard Sent mailbox",
      sentMailboxDescription:
        "Optional. Leave blank unless the mail server does not advertise its standard Sent mailbox.",
      passed: "Passed",
      failed: "Failed",
      notTested: "Not tested",
      checking: "Testing…",
      dnsError: "Cannot resolve the server. Check the hostname.",
      refusedError: "Connection refused. Check the port and security settings.",
      tlsError:
        "Secure connection failed. Check the server address, port, encryption settings and certificate with your administrator.",
      timeoutError: "Connection timed out. Check your network and try again.",
      authError:
        "Username or password rejected. Check the login name format and password or app password.",
      gmailHint:
        "Use your full Gmail address and an app password with 2-Step Verification, or connect Gmail with Google.",
      connectionUnknown:
        "The server did not give a specific reason. Check the host, port, login name and whether the account allows this protocol.",
      usernameHint:
        "Use the login name required by your provider, such as alex or alex@example.com.",
      test: "Test connection",
      testing: "Testing…",
      testPassed: "IMAP and SMTP connections succeeded.",
      testRequired: "Test both connections before saving.",
      testFirst: "Test the current settings before saving.",
      passwordRequired: "Enter the current password before testing.",
      invalidHost:
        "Enter a hostname or IP address without a URL or port. Use the separate port field.",
      invalidEmail: "Enter valid email and From addresses.",
      missingFields: "Username and both server hosts are required.",
      invalidPort: "Ports must be numbers from 1 to 65535.",
      saveFailed: "Couldn’t save the email account.",
      deleteFailed: "Couldn’t remove the email account.",
      saving: "Saving…",
    },
    access: {
      title: "Your access",
      admin: "You have admin access.",
      write: "You have permission to send messages and make changes.",
      read: "You can view settings and activity.",
      sessionWrite: "You have permission to work in your own sessions.",
      sessionRead: "You have permission to view your own sessions.",
      limited: "Your access is limited.",
      limits: "Sessions, browsers, and tools may have additional restrictions.",
      help: "Missing something you need?",
      nextStep: "Ask your admin to review your access. Reconnect after they make changes.",
      reconnect: "Reconnect",
      adminRequest: "Admin access",
      adminRequestHint:
        "Request admin access for this browser. An admin must approve this device separately.",
      connecting: "Connecting… Your access will appear when the connection is ready.",
      details: "Show details",
      description:
        "These permissions were granted when you connected. A role can limit them, but does not grant extra permissions.",
      scopes: "Granted scopes",
      unknown: "Couldn’t confirm your access. Reconnect to try again.",
      none: "This connection has no permissions.",
    },
    identity: {
      title: identity.title,
      menuLabel: identity.menuLabel,
      menuButtonLabel: identity.menuButtonLabel,
      description: identity.description,
      loading: "Loading your identity…",
      profileUnavailable: "Couldn’t load your profile. Try again.",
      unidentified:
        "This connection has no personal profile; sign in through Cloudflare Access, Tailscale Serve, or a trusted proxy to set a name and avatar.",
      writeRequired: "You need permission to edit your profile. Ask an admin for access.",
      avatar: identity.avatar,
      avatarDescription: "PNG, JPEG, or WebP. Images are resized to 256 × 256 or smaller.",
      avatarLimits: "PNG, JPEG, or WebP.",
      chooseAvatar: identity.chooseAvatar,
      processingAvatar: "Processing…",
      displayName: identity.displayName,
      displayNameDescription: "Shown to other people using OpenClaw.",
      linkedEmails: identity.linkedEmails,
      linkedEmailsDescription:
        "Used for sign-in and profile linking. Commit credit can use a different address.",
      attribution: identity.attribution,
      githubAccount: "GitHub sign-in",
      githubAccountDescription:
        "Verified sign-in identity, not permission to publish. Manage publishing access separately.",
      githubVerified: "Verified",
      githubUnavailable: "Unavailable",
      githubUnavailableDescription:
        "No single verified GitHub sign-in account is available to display.",
      ownerGithubDescription:
        "GitHub-backed sign-in through Cloudflare Access or Tailscale Serve provides this identity.",
      gitCoauthor: "Git co-author credit",
      gitCoauthorShort:
        "Adds the GitHub identity selected for the publishing host to public commit history.",
      gitCoauthorDescription:
        "When available, adds this profile’s organization-provided details, public GitHub noreply address or verified enterprise email address to shared-session commits. The email address is visible in commit history. Turning it off affects future commits only.",
      gitCoauthorChanged: "Credit details changed. Review them and enable credit again.",
      gitCoauthorOrganization:
        "Adds the name and email supplied by your organization to public commit history.",
      gitCoauthorGithub:
        "Adds your verified GitHub identity to commits using its public noreply address.",
      gitCoauthorConfigure:
        "Ask your administrator to supply co-author details through your sign-in proxy, or use supported GitHub sign-in.",
      ownerGitCoauthorDescription:
        "Requires GitHub-backed sign-in through Cloudflare Access or Tailscale Serve.",
      prAttribution: "Add OpenClaw attribution to pull requests",
      prAttributionShort: "Appends this link to new pull requests:",
      prAttributionDescription:
        "Appends this link to new pull requests. Off by default and separate from Git co-author credit. Does not add work-session links.",
      prAttributionLink: "🦞 Made with OpenClaw",
      avatarErrors: {
        invalid: "Couldn’t process that image. Try another image.",
        sourceTooLarge: "Choose an image that is 10 MB or smaller.",
        tooLarge: "The processed avatar is larger than 512 KB.",
      },
    },
  },
} satisfies TranslationMap;

export const registerProfileEnglish = Object.assign(
  () => {
    // Shared menu/search labels stay eager; editor copy loads with its consumers.
    Object.assign(en.profilePage, {
      discord: enProfile.profilePage.discord,
      openclawId: enProfile.profilePage.openclawId,
      email: enProfile.profilePage.email,
    });
    en.profilePage.access = enProfile.profilePage.access;
    Object.assign(en.profilePage.identity, enProfile.profilePage.identity);
  },
  { catalog: enProfile },
);
