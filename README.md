# TicketReplied

Vencord userplugin. Ticket kanallarını duruma göre renklendirir.

Kaynak depo: https://github.com/turgutersoz/royroy-ticketReplied

## Kurulum

Bu plugin, kaynaktan derlenen bir Vencord kurulumuna eklenir.

1. Klasörü `Vencord/src/userplugins/royroy-ticketReplied` altına koy.
2. Vencord klasöründe `pnpm build` çalıştır.
3. Discord'u tamamen kapatıp aç.
4. Ayarlar → Vencord → Plugins → TicketReplied.

## Güncelleme

Discord içinde:

1. Ayarlar → TicketReplied
2. **Güncellemeyi kontrol et**
3. Yeni sürüm varsa **Güncelle**

Güncelle düğmesi GitHub'daki dosyaları indirir, Vencord'u yeniden derler, açık Discord istemcilerini kapatıp tekrar açar. Bunun için o bilgisayarda Vencord kaynak klasörü ve Node.js gerekir.

## Onarım

`installPluginUpdate is not a function` veya güncelleme motoru yoksa portable şart değil. PowerShell'de:

```powershell
irm https://raw.githubusercontent.com/turgutersoz/royroy-ticketReplied/main/repair.ps1 | iex
```

Betik Vencord klasörünü bulur (Discord asar / yaygın portable yollar), plugin'i GitHub'dan çeker, derler ve Stable/Canary'ye gömer. Bitince Discord'u tamamen kapatıp aç.

## Yayın

Geliştirme kopyası yerelde durur. Yeni sürümü GitHub'a göndermek için proje kökünde:

```powershell
.\publish-ticketreplied.ps1 -Notes "ne değişti"
```
