export class ControlUiGitHubError extends Error {
  readonly retryAtMs: number | undefined;
  readonly upstreamStatus: number;
  readonly retryable: boolean;

  // Messages are authored here or by the metadata parser, never upstream bodies.
  constructor(
    readonly statusCode: number,
    message: string,
    options: { retryAtMs?: number; upstreamStatus?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = "ControlUiGitHubError";
    this.upstreamStatus = options.upstreamStatus ?? statusCode;
    this.retryAtMs = options.retryAtMs;
    this.retryable =
      options.retryable ??
      (statusCode === 429 ||
        (options.upstreamStatus !== undefined && options.upstreamStatus >= 500));
  }

  get retryAfterMs(): number | undefined {
    // Cached failures must keep the original reset time when a hovercard reopens.
    return this.retryAtMs === undefined ? undefined : Math.max(0, this.retryAtMs - Date.now());
  }
}

export class GitHubOrganizationRestriction extends ControlUiGitHubError {
  constructor() {
    super(
      403,
      "GitHub organization OAuth App access restricted (HTTP 403). Ask an organization owner to approve the OAuth App for this organization. Signing in again alone will not grant access.",
    );
  }
}

export class ControlUiGitHubTransportError extends ControlUiGitHubError {
  constructor(message: string) {
    super(502, message, { retryable: true, retryAtMs: Date.now() + 10000 });
  }
}

export class GitHubGraphQLUnavailableError extends ControlUiGitHubError {
  constructor(upstreamStatus: number) {
    super(403, "GitHub GraphQL access is unavailable for the selected credential", {
      upstreamStatus,
      retryable: false,
    });
  }
}

export function formatControlUiGitHubPreviewError(error: unknown): {
  details?: { code: "GITHUB_ITEM_UNAVAILABLE" };
  message: string;
  retryable: boolean;
  retryAfterMs?: number;
} {
  if (error instanceof ControlUiGitHubTransportError) {
    return { message: `${error.message}. Retry or check GitHub availability.`, retryable: true };
  }
  if (error instanceof ControlUiGitHubError) {
    const status = `HTTP ${error.upstreamStatus}`;
    switch (error.statusCode) {
      case 401:
        return {
          message: `GitHub authentication failed (${status}). Reconnect the GitHub identity in Settings.`,
          retryable: false,
        };
      case 403:
        if (error instanceof GitHubOrganizationRestriction) {
          return { message: error.message, retryable: false };
        }
        return {
          message: `GitHub access denied (${status}). Check the configured GitHub identity's repository access.`,
          retryable: false,
        };
      case 404:
        // The shared server credential must not reveal whether a private repository exists.
        return {
          message:
            "GitHub could not find this item or confirm access (HTTP 404). Open the original on GitHub and check the link and repository access.",
          details: { code: "GITHUB_ITEM_UNAVAILABLE" },
          retryable: false,
        };
      case 429: {
        const retryAfterMs = error.retryAfterMs;
        const wait =
          retryAfterMs === undefined ? "Wait" : `Wait ${Math.ceil(retryAfterMs / 1_000)} seconds`;
        return {
          message: `GitHub API rate limit exceeded (${status}). ${wait} and retry.`,
          retryable: true,
          ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        };
      }
      case 502:
        return {
          message: `${error.message.slice(0, 256)}. Retry or check GitHub availability.`,
          retryable: true,
        };
    }
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { message: "GitHub request timed out. Retry shortly.", retryable: true };
  }
  // Credential subprocess errors and arbitrary transport diagnostics can contain secrets.
  return {
    message: "GitHub preview could not be loaded. Retry or check the server logs.",
    retryable: false,
  };
}
