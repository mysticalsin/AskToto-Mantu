# salt.py <file> <user data folder>: what the identity key's file holds, and the key itself (as a short hash) when the app's master key opens it.
import hashlib, subprocess, sys
raw = open(sys.argv[1], 'rb').read(); kind = 'v10' if raw[:3] == b'v10' else 'master key' if raw[:8] == b'ATKAES1\n' else f'{len(raw)} raw bytes'
salt = raw if len(raw) == 32 else None
if kind == 'master key':
    account = hashlib.sha256(sys.argv[2].encode()).hexdigest()[:32]
    try:  # a locked keychain asks a person, and this script would wait for ever
        r = subprocess.run(['security', 'find-generic-password', '-s', 'com.mantu.asktoto.master-key', '-a', account, '-w'], capture_output=True, text=True, timeout=8)
    except subprocess.TimeoutExpired:
        print(kind, '| the keychain gave no answer in 8 s'); sys.exit(0)
    if r.returncode == 0:
        import base64
        b = raw[8:]; code = "const c=require('crypto'),k=Buffer.from(process.argv[1],'hex'),b=Buffer.from(process.argv[2],'hex');const d=c.createDecipheriv('aes-256-gcm',k,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));process.stdout.write(Buffer.concat([d.update(b.subarray(28)),d.final()]))"
        n = subprocess.run(['node', '-e', code, r.stdout.strip(), b.hex()], capture_output=True)
        salt = base64.b64decode(n.stdout) if n.returncode == 0 else None
print(kind, '| key', hashlib.sha256(salt).hexdigest()[:10] if salt else 'not readable')
