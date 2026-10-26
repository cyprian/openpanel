#!/usr/bin/env python3
"""Render reviewable v3 configuration without changing an active installation."""
import argparse
import re
import secrets
import shlex
from pathlib import Path


def load_env(source: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in source.splitlines():
        match = re.match(r'^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$', line)
        if match:
            key, raw = match.groups()
            parts = shlex.split(raw, comments=True)
            values[key] = parts[0] if parts else ''
    return values


def prepare(root: Path, templates: Path, replicas: int) -> None:
    original = (root / '.env').read_text()
    values = load_env(original)
    if not values.get('COOKIE_SECRET'):
        raise ValueError('COOKIE_SECRET is required; preserve the existing signing secret')
    additions: dict[str, str] = {}

    def default(key: str, value: str) -> None:
        if not values.get(key):
            additions[key] = value
            values[key] = value

    default('AUTH_SECRET', values['COOKIE_SECRET'])
    default('ADMIN_USERNAME', values.get('BULLBOARD_USERNAME', ''))
    default('ADMIN_PASSWORD', values.get('BULLBOARD_PASSWORD', ''))
    default('KAFKA_BROKERS', 'op-rp:9092')
    default('KAFKA_EVENTS_TOPIC_PARTITIONS', '2')
    default('AUTOMATIC_MIGRATIONS', 'true')
    default('PACKAGE_REGISTRY_TOKEN', secrets.token_hex(32))
    default('ML_STORAGE_DIR', '/var/lib/openpanel/ml')
    default('PACKAGE_REGISTRY_DIR', '/var/lib/openpanel/packages')
    if values.get('SELF_HOSTED', '').lower() != 'true':
        raise ValueError('SELF_HOSTED=true is required for this self-hosted upgrade')
    partitions = int(values['KAFKA_EVENTS_TOPIC_PARTITIONS'])
    if partitions < 1:
        raise ValueError('Kafka partition count must be positive')
    # Keep every original line, including provider keys and unknown custom settings.
    # Docker Compose accepts single-quoted literal values with escaped quotes.
    appended = '\n# Added by the fork v3 configuration preview\n'
    for key, value in additions.items():
        literal = value.replace("'", "\\'")
        appended += f"{key}='{literal}'\n"
    preview = root / '.env.v3'
    preview.write_text(original.rstrip() + '\n' + appended)
    preview.chmod(0o600)
    compose = (templates / 'docker-compose.template.yml').read_text()
    compose = compose.replace('$OP_WORKER_REPLICAS', str(replicas))
    (root / 'docker-compose.v3.yml').write_text(compose)
    bootstrap = (templates / 'redpanda/bootstrap.template.yaml').read_text()
    bootstrap = bootstrap.replace('$KAFKA_EVENTS_TOPIC_PARTITIONS', str(partitions))
    (root / 'redpanda').mkdir(exist_ok=True)
    (root / 'redpanda/bootstrap.yaml.v3').write_text(bootstrap)
    caddy = root / 'caddy/Caddyfile'
    if caddy.exists():
        proxy = caddy.read_text().replace('op-worker:9999', 'op-worker:3000')
        custom = ''
        for prefix in ('/ml*', '/packages*'):
            if f'handle {prefix}' not in proxy:
                custom += f'    handle {prefix} {{\n        reverse_proxy op-api:3000\n    }}\n\n'
        proxy = proxy.replace('    reverse_proxy /* op-dashboard:3000', custom + '    reverse_proxy /* op-dashboard:3000', 1)
        if 'redir / /bullboard/' not in proxy:
            proxy = proxy.replace('    reverse_proxy op-worker:3000', '    redir / /bullboard/\n    reverse_proxy op-worker:3000')
        caddy.with_name('Caddyfile.v3').write_text(proxy)
    print('Prepared .env.v3, docker-compose.v3.yml, and Redpanda/Caddy previews. Active files are unchanged.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, default=Path(__file__).resolve().parent)
    parser.add_argument('--replicas', type=int, default=2)
    args = parser.parse_args()
    if args.replicas < 1:
        parser.error('--replicas must be positive')
    prepare(args.directory.resolve(), Path(__file__).resolve().parent, args.replicas)
