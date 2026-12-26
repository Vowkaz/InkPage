# InkPage for a team

In team mode, one computer runs InkPage and everyone comes in with their own account. You know which person or agent opened, exported or changed each document. Personal use does not need any of this.

What to know first:

- **Each person asks Claude with their own account,** and has their own conversation. They sign in on the page itself, administrators included. Claude Code keeps each sign-in in a folder of its own on that computer, so people should trust who controls it. Check Anthropic's terms before you use it for a company.
- **The files are not encrypted.** Whoever can read the folder of the documents can read everything, without InkPage. See [the computer](#the-computer).
- **Other computers need HTTPS.** Without it, InkPage refuses them, because passwords could be read on the way.

## Turn it on

On the computer that runs InkPage, open it at `localhost`, click **Turn on team mode** at the bottom of the page, and choose your name and password. You are the first administrator.

If there was a team before, sign in there as one of its administrators.

To go back to personal mode, an administrator opens **Team** on that same computer, clicks **Turn off team mode** and types the password again.

### With a command

It does the same, for a computer without a screen or when no administrator remembers the password. In the folder of the code, as the user that runs InkPage:

```sh
npm run team -- on Ana
```

It shows an invitation for Ana. There is no need to restart. If you chose the folder of the documents with `INKPAGE_DATA`, or another `PORT`, put the same ones before the command.

| To | Run |
| --- | --- |
| See if it is on, and the accounts | `npm run team` |
| Make a new invitation, for someone who forgot the password | `npm run team -- invite Ana` |
| Go back to personal mode | `npm run team -- off` |

Turning it on or off signs everyone out and ends the links that were shared in personal mode. **With it off, any program on the computer has full access again.** The accounts are kept.

## People and agents

Administrators have **Team** at the bottom of the page. There they add people and agents, make new invitations and keys, cancel access and read the log.

- **A person** gets a link, valid once and for 72 hours, and chooses a password.
- **An agent** gets a key, shown once. Give it to the agent with [agent.md](agent.md).
- **Cancelling access** works at once, on every device. The name stays in the history, and nobody else can take it.

## Share a document

Whoever manages a document clicks **Share**, creates its link and sends it. Nobody has to go to the computer that runs InkPage.

- **Whoever has the link** opens only that document, to read or to edit. Without an account, they create one with a name and a password, and are then part of the team: they can create documents, and open the ones shared with everyone on the team.
- **The link stays the same** until it is changed or removed. That does not send away who already came by it: change their access in the same place.
- **The log** says who created a link and who came by it. An administrator can cancel any account.

## Who opens what

Whoever creates a document manages it, and chooses in **Share** who else can read, edit or manage it.

- **Everyone on the team** covers people. Each agent needs its own access, and cannot manage a document.
- **Administrators** open every document, and only they delete one.
- **Workbooks from before** team mode are only for administrators, until someone gives access.

The log keeps sign-ins, failed attempts, openings, exports, renames, deletions and changes of access for one year. Reading the same document again within an hour is one line. It never has passwords, keys or what is written. Changes to the text are in the history of each document.

## HTTPS

### With Tailscale

The simplest way, without a domain or an open port. Install [Tailscale](https://tailscale.com/download) on the computer that runs InkPage and on the others, turn on HTTPS certificates in its admin console, and run:

```sh
tailscale serve --bg 4690
```

It shows an address like `https://computer.your-net.ts.net`, which does not change when the IP does. Use that name in `INKPAGE_ALLOWED_HOSTS`, with `INKPAGE_PROXY=1`, as shown below. Someone outside your Tailscale network needs [this computer shared with them](https://tailscale.com/kb/1084/sharing).

### With a domain

Put a proxy on the same computer. InkPage stays closed to the network, and only the proxy reaches it. With [Caddy](https://caddyserver.com/docs/install), this is the whole `Caddyfile`:

```
docs.example.com {
	reverse_proxy 127.0.0.1:4690
}
```

Then tell InkPage the name it is opened by, and that there is a proxy. With the service:

```sh
systemctl --user edit inkpage
```

```ini
[Service]
Environment=INKPAGE_ALLOWED_HOSTS=docs.example.com
Environment=INKPAGE_PROXY=1
```

```sh
systemctl --user restart inkpage
```

- **Do not set `INKPAGE_HOST`.** It would open the port to the network without the proxy.
- **`INKPAGE_PROXY=1`** makes the limit of wrong passwords count by the address of each person. Without it, everyone shares one limit. Only set it with a proxy.
- **A name that only exists inside the company** cannot get a public certificate. Add `tls internal` to the block, and install Caddy's root certificate on the other computers.
- **Another proxy** has to keep the `Host` header and send `X-Forwarded-For` and `X-Forwarded-Proto`, replacing what came from outside. InkPage refuses requests that do not say `https` there. Turn off buffering, or live changes arrive late.

Make the invitations from the HTTPS address, because the link starts with the address you are using.

## The computer

A program that runs as the same system user as InkPage can read the database and change it, whatever its access is. **If agents run on that computer, give InkPage a user of its own.** On Linux:

```sh
sudo useradd --create-home --shell /bin/bash inkpage
sudo chmod 700 /home/inkpage
sudo loginctl enable-linger inkpage
sudo machinectl shell inkpage@
```

The last command opens a terminal as that user (`machinectl` is in the package `systemd-container` on some systems). There, install InkPage and sign in to Claude Code as the [README](../README.md#install) says. Agents run as other users, without `sudo`, and use the key.

## Backup

Everything is in one folder, of the user that runs InkPage: `~/.local/share/inkpage`, or the one in `INKPAGE_DATA`. Copy it with the app stopped, or the copy may miss the last changes:

```sh
systemctl --user stop inkpage
cp -a ~/.local/share/inkpage ~/inkpage-backup-$(date +%F-%H%M%S)
systemctl --user start inkpage
```

To restore, keep the current folder until you have checked the result:

```sh
systemctl --user stop inkpage
mv ~/.local/share/inkpage ~/.local/share/inkpage-before-$(date +%F-%H%M%S)
cp -a ~/inkpage-backup-2026-01-31-180000 ~/.local/share/inkpage
systemctl --user start inkpage
```

- **A backup has every document, the accounts and the log.** Keep it as safe as the computer, and also somewhere else.
- **Restoring also brings back old access:** accounts, passwords and keys go back to how they were that day. Check **Team** afterwards, and cancel again whoever should not be there.
