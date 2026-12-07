# Retro inbox: landing track


## Entries

### R?: A search page's photo id can disagree with its caption

**What happened:** The Unsplash search listing gave one id (`photo-1604177091072`) captioned "woman
in purple shirt", but the downloaded file showed a man with a laptop. Crediting by caption would
have been wrong.
**Fix:** Look at every downloaded image before crediting it; drop any whose photographer cannot be
matched to what it shows (that one was dropped).
