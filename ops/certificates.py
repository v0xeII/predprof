"""Локальный сертификат сервера и короткоживущий ключ центра сертификации."""
import ipaddress
import os
import secrets
import ssl
import subprocess
import tempfile
from pathlib import Path


def addresses():
    values = subprocess.check_output(["hostname", "-I"], text=True).split()
    if extra := os.environ.get("OTCHET_PUBLIC_IP"):
        values.append(str(ipaddress.IPv4Address(extra)))
    return sorted({"127.0.0.1"} | {v for v in values if ipaddress.ip_address(v).version == 4})


def _openssl(folder, *args):
    subprocess.run(["openssl", *args], cwd=folder, stdin=subprocess.DEVNULL,
                   capture_output=True, check=True)


def _valid(folder, ips):
    try:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(folder / "server.crt", folder / "server.key")
        _openssl(folder, "x509", "-in", "server.crt", "-checkend", "604800", "-noout")
        _openssl(folder, "verify", "-CAfile", "ca.crt", "-verify_hostname", "localhost", "server.crt")
        for host in ips:
            _openssl(folder, "verify", "-CAfile", "ca.crt", "-verify_ip", host, "server.crt")
        return True
    except (OSError, subprocess.CalledProcessError):
        return False


def prepare(folder: Path, ips):
    """Возвращает только после проверки подписи, ключа и всех IP-адресов."""
    if _valid(folder, ips):
        return
    folder.mkdir(mode=0o700, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        path = Path(temp)
        # Закрытый ключ CA исчезает сразу после подписи единственного сертификата.
        _openssl(path, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "366",
                 "-keyout", "ca.key", "-out", "ca.crt", "-subj", f"/CN=Otschet {secrets.token_hex(4)}",
                 "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0",
                 "-addext", "keyUsage=critical,keyCertSign,cRLSign")
        _openssl(path, "req", "-new", "-newkey", "rsa:2048", "-nodes", "-sha256",
                 "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=localhost")
        san = ",".join(["DNS:localhost", *(f"IP:{ip}" for ip in ips)])
        (path / "extensions").write_text(
            "basicConstraints=critical,CA:FALSE\n"
            "keyUsage=critical,digitalSignature,keyEncipherment\n"
            "extendedKeyUsage=serverAuth\n"
            f"subjectAltName={san}\n", encoding="ascii",
        )
        _openssl(path, "x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key",
                 "-CAcreateserial", "-out", "server.crt", "-days", "365", "-sha256", "-extfile", "extensions")
        if not _valid(path, ips):
            raise RuntimeError("Не удалось проверить сертификат HTTPS.")
        for name in ("server.key", "server.crt", "ca.crt"):
            (path / name).replace(folder / name)
    print("Создан сертификат HTTPS. Для телефона скопируйте только", folder / "ca.crt")
    subprocess.run(["openssl", "x509", "-in", folder / "ca.crt", "-noout", "-fingerprint", "-sha256"],
                   check=True)
