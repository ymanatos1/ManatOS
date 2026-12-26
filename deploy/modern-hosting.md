# Modern ManatOS hosting (NG1 and EJS1)

The API defaults to port 3000, NG1 to 3002 and EJS1 to 3003. EJS0 retains its legacy deployment. Each modern UI exposes its own HTTP host and proxies browser API requests to the configured API. A browser never needs the API origin.

## Optional network settings

| Setting                             | Omitted, empty or `.`           | Other forms                                          |
| ----------------------------------- | ------------------------------- | ---------------------------------------------------- |
| API `API_PORT`                      | 3000                            | Absolute port or signed offset from 3000             |
| UIS `UI_PORT`                       | 3002 (NG1), 3003 (EJS1)         | Absolute port or signed offset from its default      |
| UIS `API_BASE_URL`                  | `http://127.0.0.1:3000`         | `*:3000`, `*:-2`, `*:+2`, or absolute HTTP(S) origin |
| UIS `UI_PUBLIC_BASE_URL`            | No configured canonical origin  | Trusted, explicit browser-facing HTTP(S) origin      |
| UIS `DOCUMENTATION_REPOSITORY_ROOT` | `..` relative to the UI package | Repository location                                  |
| UIS `UI_TRUST_PROXY`                | `loopback`                      | `false` or comma-separated trusted ingress IPs/CIDRs |

A hosting provider's process-specific `PORT` is used when supplied; an incompatible explicit service port fails startup. Signed API address offsets use the resolved UI listening port, not the browser-facing reverse-proxy port. Loopback abbreviations are for the same network namespace; use an explicit API service/DNS address across containers or machines. Keep required authentication and internal credentials configured separately; nothing in this scheme transmits them to the browser.

NG1 now has one listening port in both development and deployment. Its development command compiles the browser and the Node host before starting the compiled host and Angular watch build. Refresh the browser after the watch build; restart the development command after changes to the Node host source. An existing `UI_PORT=3004` now means NG1 listens on 3004, rather than a second resource server. To switch to 3002, set `UI_PORT=.`. To test the +2 offset from 3002, set `UI_PORT=+2` and use port 3004. Retarget external forwarding when changing the actual listening port.

## Ingress

With default ports, directly access NG1 on localhost, LAN or Tailscale HTTP port 3002, and EJS1 on 3003. Configure Tailscale Serve HTTPS ports (for example 8444 and 8445) to forward to those local HTTP ports. A separately exposed API HTTPS endpoint is not required for either UI.

For a conventional single trusted local reverse proxy, forward **all** paths for each UI domain to its UI host. In particular, do not split out `/api`, `/health`, `/_manatos`, or OAuth callback routes. For example, inside a TLS-enabled nginx server for NG1 at its default port:

```nginx
location / {
    proxy_pass http://127.0.0.1:3002;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

For EJS1 use its own domain and port 3003. For cloud deployment configure the provider's actual ingress and process port. Trust only ingress peers that sanitize forwarded headers; configure firewall rules so private services cannot be reached unintentionally. Production uses `NODE_ENV=production` and HTTPS. The `UI_ENVIRONMENT` setting can independently select diagnostics/presentation behavior.

Direct browser clients of the API still require explicitly allowed CORS origins, while modern UIS requests are same-origin. OAuth requires an exact registered callback for the chosen UI origin; omitting the canonical origin permits only eligible local development OAuth. Email links may automatically use the serving machine's direct trusted IP origin; set a recipient-accessible canonical public origin for DNS/reverse-proxy addresses. Password sign-in does not require that setting. Do not use arbitrary forwarded Host values to construct external authentication links.

Tab-specific authentication is unchanged. For plain HTTP on non-secure browser origins the existing tab isolation policy creates a new authentication scope after document reload when Web Locks are unavailable; HTTPS avoids that browser limitation where Web Locks are supported.
