# AWS nginx security deployment

From the project directory on the EC2 instance, run:

```bash
sudo bash deployment/setup-nginx-security.sh
```

The script updates only installed nginx packages using the configured Ubuntu
repositories, installs the headers-more module, installs
`nginx-security.conf` under `/etc/nginx/conf.d/`, validates the nginx
configuration, and reloads nginx only after validation succeeds. An existing
security snippet is backed up before it is replaced.

The snippet hides nginx version details and adds CSP, anti-framing, `nosniff`,
referrer, permissions, and HSTS headers to static responses for
`barangay-monitoring-system.duckdns.org`. HSTS is sent only for HTTPS requests
or requests marked HTTPS by the trusted proxy. It intentionally does not set
`includeSubDomains`.

Nginx does not inherit `add_header` directives from the `http` context when a
`server` block defines its own `add_header` directives. If the site has any,
merge the security headers into that site's `server` block or include the
security snippet there, then run `sudo nginx -t` and reload nginx.

After deployment, check the public site:

```bash
curl -sSI https://barangay-monitoring-system.duckdns.org/
```

Confirm that the response has the security headers and no detailed nginx
version in `Server`. Also check `nginx -v` and `apt-cache policy nginx` to
confirm which package version and security updates are installed. Ubuntu may
backport security fixes without changing the upstream version number, so
re-run ZAP and verify the package's CVE status rather than relying on the
version string alone.

The report's numeric values in the JavaScript bundle match MD5 algorithm
constants in bundled code, not application timestamps or user records.
