#!/bin/sh
# Blocks a commit that could carry real data or a key into this public repo.
#   sh tools/precommit-check.sh          checks staged files (what a commit would contain)
#   sh tools/precommit-check.sh --all    checks every file git tracks
# Uses perl for matching because the grep that ships with macOS can't do these patterns.
# It never prints what it matched, only the file and line.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 2

mode=staged
[ "${1:-}" = "--all" ] && mode=all

list() {
  if [ "$mode" = all ]; then git ls-files -z; else git diff --cached --name-only --diff-filter=ACMR -z; fi
}

list | MODE="$mode" perl -0 -ne '
  use strict; use warnings;
  our (%hits, $files);
  chomp(my $path = $_);
  next unless length $path;
  $files++;

  my $media = qr/\.(mp3|m4a|m4b|wav|aac|ogg|oga|opus|flac|amr|3gp|3gpp|wma|aiff?|caf|mp4|m4v|mov|mkv|webm|avi)$/i;
  push @{$hits{media}}, $path if $path =~ $media;
  push @{$hits{backup}}, $path if $path =~ /\.relay$/i;
  push @{$hits{private}}, $path if $path =~ m{(^|/)private/};

  # Read the staged version, not the file on disk: they can differ.
  my $content = do {
    local $/;
    open(my $fh, "-|", "git", "show", ":$path") or die "cannot read $path";
    binmode $fh;
    my $c = <$fh>;
    defined $c ? $c : "";
  };

  # A recording or backup that was renamed is still a recording or backup.
  push @{$hits{media}}, "$path (audio or video inside)"
    if $path !~ $media && $content =~ /\A(?:ID3|\xFF[\xFB\xF3\xF2\xF1\xF9]|RIFF....WAVE|OggS|fLaC|#!AMR|....ftyp|\x1A\x45\xDF\xA3)/s;
  push @{$hits{backup}}, "$path (backup inside)" if $path !~ /\.relay$/i && $content =~ /\A\s*\{"format":\s*"relay-backup"/;

  my $n = 0;
  for my $line (split /\n/, $content, -1) {
    $n++;
    push @{$hits{phone}}, "$path:$n" if $line =~ /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/;
    push @{$hits{email}}, "$path:$n"
      if $path !~ m{^(samples|docs)/} && $line =~ /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
    push @{$hits{key}}, "$path:$n" if $line =~ /AIza[0-9A-Za-z_\-]{35}/;
  }

  END {
    my @checks = (
      [phone   => "Indian mobile numbers"],
      [email   => "email addresses outside samples/ and docs/"],
      [media   => "audio or video files"],
      [backup  => ".relay backups"],
      [private => "anything under private/"],
      [key     => "Google API keys"],
    );
    printf "Relay commit check: %d %s file(s)\n", $files // 0, $ENV{MODE} eq "all" ? "tracked" : "staged";
    my $bad = 0;
    for (@checks) {
      my ($key, $label) = @$_;
      my @found = @{$hits{$key} // []};
      printf "  %-4s %s\n", @found ? "FAIL" : "ok", $label;
      print "         $_\n" for @found;
      $bad ||= @found;
    }
    print $bad ? "BLOCKED. Remove these before committing.\n" : "Safe to commit.\n";
    $? = $bad ? 1 : 0;
  }
'
