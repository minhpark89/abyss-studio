"""Protect a proxy URL for the current Windows user. Data flows only through pipes."""
import sys

import win32crypt


def main():
    data = sys.stdin.buffer.read()
    if sys.argv[1] == "seal":
        result = win32crypt.CryptProtectData(data, "Abyss Chrome proxy", None, None, None, 1)
    elif sys.argv[1] == "open":
        result = win32crypt.CryptUnprotectData(data, None, None, None, 1)[1]
    else:
        return 1
    sys.stdout.buffer.write(result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
