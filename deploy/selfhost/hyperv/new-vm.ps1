<#
Make the LSR site's Ubuntu Server 24.04 VM on a Windows Hyper-V host (Windows 10/11 Pro or
Server), walled off from the host and its network. Run in an elevated PowerShell.

  .\new-vm.ps1 -SshKey (Get-Content ~\.ssh\id_ed25519.pub)       # step 1: create and install
  .\new-vm.ps1 -Finish                                           # step 2: after it powers off
  .\new-vm.ps1 -Isolate                                          # re-apply the network rules only

Step 1 installs Ubuntu unattended from the server ISO, using a small CIDATA disk that the installer
reads. The installer stops once to ask "Continue with autoinstall? (yes|no)": open the VM in
Hyper-V Manager (Connect...) and type yes. When it powers off (about 10 minutes), run step 2,
which removes the installer disks and boots the VM. Then follow docs/self-hosting.md: copy
deploy/selfhost to the VM and run bootstrap.sh.

What keeps the host safe from the VM, even from root inside it:
- Fixed memory and a CPU cap, so the VM can't starve the host.
- Its own NAT switch (10.99.0.0/24 by default; the VM is .10, the host .1) instead of the Default
  Switch, so the address is fixed and the rules below have a stable target.
- Port rules on the VM's network adapter, enforced by Hyper-V's virtual switch on the host: the VM
  can't reach any private or tailnet address (the host, the home network, other VMs, tailnets),
  only the public internet. The one exception is the host opening SSH to the VM (stateful, so only
  replies go back). The VM can't see or change these rules.
- The integration services that pass data between host and guest (file copy, key-value exchange)
  are off; there are no shared folders.
#>
param(
  [string]$Name = 'lsr-web',
  # Sized from the 2026-12-03 load test (docs/self-hosting.md): one site renders on one core and
  # peaks under 1 GB; the rest is Ubuntu, Docker and headroom for updates and deploys
  [int]$Cpus = 2,
  # Share of those CPUs the VM may use at most, so the host always keeps headroom
  [int]$CpuLimitPercent = 100,
  [int]$MemoryGB = 3,
  [int]$DiskGB = 60,
  [string]$Root = 'C:\VMs',
  # https://releases.ubuntu.com/24.04/ (the live server ISO)
  [string]$Iso = 'C:\VMs\iso\ubuntu-24.04.5-live-server-amd64.iso',
  # Public key(s) for the VM's admin user; password login stays off
  [string[]]$SshKey,
  [string]$User = 'lsr',
  [string]$Switch = 'LSR-NAT',
  # First three octets of the VM's /24: the host is .1, the VM .10
  [string]$Subnet = '10.99.0',
  [switch]$Finish,
  [switch]$Isolate
)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $Root $Name
$cidata = Join-Path $dir 'cidata.vhdx'
$hostIp = "$Subnet.1"
$vmIp = "$Subnet.10"

function Set-Isolation {
  Get-VMNetworkAdapterExtendedAcl -VMName $Name | Remove-VMNetworkAdapterExtendedAcl
  # Every private, shared-address (tailnets) and link-local range, both directions
  $blocked = '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', 'fe80::/10', 'fc00::/7'
  # Each rule needs its own weight (Hyper-V refuses a duplicate); all of these sit below the allow
  $weight = 10
  foreach ($range in $blocked) {
    foreach ($direction in 'Outbound', 'Inbound') {
      Add-VMNetworkAdapterExtendedAcl -VMName $Name -Action Deny -Direction $direction -RemoteIPAddress $range -Weight $weight | Out-Null
      $weight++
    }
  }
  # The host may open SSH to the VM (setup, and a way in if Tailscale is down). Higher weight wins;
  # stateful lets that session's replies out and nothing else
  Add-VMNetworkAdapterExtendedAcl -VMName $Name -Action Allow -Direction Inbound -RemoteIPAddress $hostIp `
    -Protocol TCP -LocalPort 22 -Weight 100 -Stateful $true | Out-Null
  "Network rules on ${Name}:"
  Get-VMNetworkAdapterExtendedAcl -VMName $Name | Sort-Object Weight -Descending |
    ForEach-Object { "  $($_.Weight) $($_.Action) $($_.Direction) $($_.RemoteIPAddress) $($_.Protocol) $($_.LocalPort)" }
}

if ($Isolate) { Set-Isolation; return }

if ($Finish) {
  if ((Get-VM -Name $Name).State -ne 'Off') { throw "$Name is still running; wait for the install to power it off" }
  Get-VMDvdDrive -VMName $Name | Remove-VMDvdDrive
  Get-VMHardDiskDrive -VMName $Name | Where-Object Path -eq $cidata | Remove-VMHardDiskDrive
  Remove-Item $cidata -ErrorAction SilentlyContinue
  Set-VMFirmware -VMName $Name -FirstBootDevice (Get-VMHardDiskDrive -VMName $Name | Select-Object -First 1)
  Start-VM -Name $Name
  "$Name is starting at $vmIp. From another machine, through this host:"
  "  scp -o ProxyJump=<this host> -r deploy/selfhost ${User}@${vmIp}:~"
  "  ssh -J <this host> ${User}@${vmIp} 'sudo bash ~/selfhost/bootstrap.sh'"
  return
}

if (-not $SshKey) { throw 'Pass -SshKey with the public key you will log in with' }
if (Get-VM -Name $Name -ErrorAction SilentlyContinue) { throw "$Name already exists" }
if (-not (Test-Path $Iso)) { throw "No ISO at $Iso; download the 24.04 live server ISO from https://releases.ubuntu.com/24.04/" }

# The VM's own NAT network. Safe to run again: each piece is made only if it's missing
if (-not (Get-VMSwitch -Name $Switch -ErrorAction SilentlyContinue)) {
  New-VMSwitch -Name $Switch -SwitchType Internal | Out-Null
}
$hostIf = "vEthernet ($Switch)"
if (-not (Get-NetIPAddress -InterfaceAlias $hostIf -IPAddress $hostIp -ErrorAction SilentlyContinue)) {
  New-NetIPAddress -InterfaceAlias $hostIf -IPAddress $hostIp -PrefixLength 24 | Out-Null
}
if (-not (Get-NetNat -Name $Switch -ErrorAction SilentlyContinue)) {
  New-NetNat -Name $Switch -InternalIPInterfaceAddressPrefix "$Subnet.0/24" | Out-Null
}

New-Item -ItemType Directory -Force $dir | Out-Null
New-VM -Name $Name -Generation 2 -Path $Root -MemoryStartupBytes ($MemoryGB * 1GB) `
  -NewVHDPath (Join-Path $dir 'disk.vhdx') -NewVHDSizeBytes ($DiskGB * 1GB) -SwitchName $Switch | Out-Null
# No checkpoints: nothing on the VM needs one (the database is Supabase; settings are app.env,
# backed up elsewhere)
Set-VM -Name $Name -StaticMemory -CheckpointType Disabled `
  -AutomaticStartAction Start -AutomaticStartDelay 30 -AutomaticStopAction ShutDown
Set-VMProcessor -VMName $Name -Count $Cpus -Maximum $CpuLimitPercent
# Ubuntu's boot loader is signed by Microsoft's UEFI CA, not the Windows template
Set-VMFirmware -VMName $Name -SecureBootTemplate MicrosoftUEFICertificateAuthority
Get-VMIntegrationService -VMName $Name | Where-Object Name -in 'Guest Service Interface', 'Key-Value Pair Exchange' |
  Disable-VMIntegrationService
Set-Isolation

# The unattended install's answers. "direct" uses the whole disk (the default LVM layout leaves
# half of it unallocated). Static address, public DNS (the host's side is blocked), no IPv6.
# The admin user logs in with the key only and needs no sudo password.
$keys = ($SshKey | ForEach-Object { "          - $($_.Trim())" }) -join "`n"
$userData = @"
#cloud-config
autoinstall:
  version: 1
  locale: en_US.UTF-8
  keyboard: { layout: us }
  timezone: America/Chicago
  network:
    version: 2
    ethernets:
      lan:
        match: { name: "e*" }
        addresses: [$vmIp/24]
        routes: [{ to: default, via: $hostIp }]
        nameservers: { addresses: [1.1.1.1, 9.9.9.9] }
        link-local: []
  storage:
    layout: { name: direct }
  ssh:
    install-server: true
    allow-pw: false
  user-data:
    hostname: $Name
    users:
      - name: $User
        groups: [sudo]
        shell: /bin/bash
        sudo: "ALL=(ALL) NOPASSWD:ALL"
        lock_passwd: true
        ssh_authorized_keys:
$keys
  shutdown: poweroff
"@

# A small FAT32 disk labelled CIDATA: cloud-init's NoCloud source reads user-data and meta-data from it
New-VHD -Path $cidata -SizeBytes 64MB -Dynamic | Out-Null
$vol = Mount-VHD -Path $cidata -Passthru | Initialize-Disk -PartitionStyle MBR -PassThru |
  New-Partition -UseMaximumSize -AssignDriveLetter |
  Format-Volume -FileSystem FAT32 -NewFileSystemLabel CIDATA -Confirm:$false
$utf8 = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText("$($vol.DriveLetter):\user-data", ($userData -replace "`r`n", "`n"), $utf8)
[IO.File]::WriteAllText("$($vol.DriveLetter):\meta-data", "instance-id: $Name`n", $utf8)
Dismount-VHD -Path $cidata
Add-VMHardDiskDrive -VMName $Name -Path $cidata

Add-VMDvdDrive -VMName $Name -Path $Iso
Set-VMFirmware -VMName $Name -FirstBootDevice (Get-VMDvdDrive -VMName $Name)
Start-VM -Name $Name
"$Name is installing: $Cpus vCPUs capped at $CpuLimitPercent%, $MemoryGB GB fixed memory, $DiskGB GB disk, at $vmIp."
"Open it in Hyper-V Manager and type yes when the installer asks to continue with autoinstall."
"When it has powered off, run:  .\new-vm.ps1 -Name $Name -Finish"
