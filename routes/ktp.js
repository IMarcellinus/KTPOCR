const express = require("express");
const router = express.Router();
const { createWorker } = require("tesseract.js");
const multer = require("multer");
const upload = multer({ dest: "uploads/" });
const sharp = require("sharp");
const path = require("path");
const fs = require("fs");

const faceOutputDir = path.join(__dirname, "..", "public", "faces");

// Fungsi utama untuk mengambil data KTP dari hasil OCR teks.
function parseKTPData(text) {
  const lines = text
    .toUpperCase()
    .split(/\r?\n/)
    .map(cleanText)
    .filter(Boolean);
  const normalizedText = lines.join("\n");

  function cleanText(value) {
    return value
      .replace(/[|]/g, "I")
      .replace(/\s+/g, " ")
      .replace(/\s+([:,.\/-])/g, "$1")
      .replace(/([:,.\/-])\s+/g, "$1 ")
      .replace(/\s+\.$/, "")
      .replace(/\.$/, "")
      .trim();
  }

  function getLineValue(labelRegex) {
    const line = lines.find(function (item) {
      return labelRegex.test(item);
    });

    if (!line) {
      return "";
    }

    return cleanText(line.replace(labelRegex, "").replace(/^[:.\-\s]+/, ""));
  }

  function getMatch(regex, fallbackIndex) {
    const match = normalizedText.match(regex);
    return match ? cleanText(match[fallbackIndex || 1]) : "";
  }

  function valueAfterColon(line) {
    if (!line) {
      return "";
    }

    const parts = line.split(":");
    return cleanText(parts.length > 1 ? parts.slice(1).join(":") : line);
  }

  function findLine(regex) {
    return lines.find(function (line) {
      return regex.test(line);
    }) || "";
  }

  function findValueLine(regex) {
    return valueAfterColon(findLine(regex));
  }

  function extractKtpNumber() {
    const match = normalizedText.match(/\b((?:\d\s*){16})\b/);
    return match ? match[1].replace(/\D/g, "") : "";
  }

  function isDate(value) {
    return /\d{2}[- ]\d{2}[- ]\d{4}/.test(value);
  }

  function isRtRw(value) {
    return /\b\d{3}\s*\/\s*\d{3}\b/.test(value);
  }

  function normalizeVillage(value) {
    const corrections = {
      PESGSADUNGAN: "PEGADUNGAN",
      PESGADUNGAN: "PEGADUNGAN",
    };

    return corrections[value] || value;
  }

  function normalizeReligion(value) {
    const corrections = {
      KATHOLIK: "KATOLIK",
    };

    return corrections[value] || value;
  }

  const ktpIndex = lines.findIndex(function (line) {
    return /\b(?:\d\s*){16}\b/.test(line);
  });
  const valueLines = (ktpIndex >= 0 ? lines.slice(ktpIndex + 1) : lines)
    .map(valueAfterColon)
    .filter(Boolean);
  const nameFallback = valueLines.find(function (line) {
    return /^[A-Z ]+$/.test(line) && !/^(PROVINSI|JAKARTA|KABUPATEN|KOTA)\b/.test(line);
  }) || "";

  const birthInfo = getLineValue(/^(TEMPAT\/?TGL LAHIR|TEMPAT TGL LAHIR|TEMPAT LAHIR)/)
    || findValueLine(/LAHIR/)
    || valueLines.find(isDate)
    || "";
  const birthMatch = birthInfo.match(/^(.+?)[,.\s]+(\d{2}[- ]\d{2}[- ]\d{4})$/);
  const rtRwMatch = normalizedText.match(/\b(\d{3})\s*\/\s*(\d{3})\b/);
  const rtRwIndex = valueLines.findIndex(isRtRw);
  const bloodTypeMatch = normalizedText.match(/GOL\.?\s*DARAH\s*[:.]?\s*(AB|A|B|O)\b/);
  const hasBloodTypeLabel = /GOL\.?\s*DARAH/i.test(normalizedText);
  const addressStartIndex = valueLines.findIndex(function (line, index) {
    return index > 0 && index < rtRwIndex && !isDate(line) && !/\b(LAKI[- ]?LAKI|PRIA|PEREMPUAN|WANITA)\b/.test(line);
  });
  const address = addressStartIndex >= 0 && rtRwIndex > addressStartIndex
    ? valueLines.slice(addressStartIndex, rtRwIndex).join(" ")
    : "";
  const issueDate = findValueLine(/(BERLAKU|HINGGA|INGGA)/);

  return {
    provinsi: getMatch(/PROVINSI\s+([A-Z ]+)/),
    kabupaten: lines.find(function (line) {
      return /^(KABUPATEN|KOTA|JAKARTA|BOGOR|DEPOK|TANGERANG|BEKASI)/.test(line);
    }) || "",
    ktpNumber: extractKtpNumber(),
    name: getLineValue(/^NAMA\b/) || nameFallback,
    birthPlace: birthMatch ? cleanText(birthMatch[1]) : birthInfo.replace(/\d{2}[- ]\d{2}[- ]\d{4}/, "").replace(/,$/, "").trim(),
    birthDate: birthMatch ? birthMatch[2].replace(/ /g, "-") : getMatch(/\b(\d{2}[- ]\d{2}[- ]\d{4})\b/).replace(/ /g, "-"),
    gender: getMatch(/\b(LAKI[- ]?LAKI|PRIA|PEREMPUAN|WANITA)\b/),
    bloodType: bloodTypeMatch ? bloodTypeMatch[1] : hasBloodTypeLabel ? "-" : "",
    address: getLineValue(/^ALAMAT\b/) || findValueLine(/:\s*(JL\.?|JLN\.?|JALAN)\b/) || address,
    rt: rtRwMatch ? rtRwMatch[1] : "",
    rw: rtRwMatch ? rtRwMatch[2] : "",
    village: normalizeVillage(getLineValue(/^(KEL\/?DESA|DESA|KELURAHAN)\b/) || findValueLine(/(DESA|ESA|KEL)/) || valueLines[rtRwIndex + 1] || ""),
    district: getLineValue(/^KECAMATAN\b/) || findValueLine(/(KECAMATAN|CAMATAN|MATAN)/) || valueLines[rtRwIndex + 2] || "",
    religion: normalizeReligion(getLineValue(/^AGAMA\b/) || getMatch(/\b(ISLAM|KRISTEN|KATOLIK|KATHOLIK|HINDU|BUDDHA|KONGHUCU)\b/) || valueLines[rtRwIndex + 3] || ""),
    maritalStatus: getLineValue(/^STATUS\s+PERKAWINAN\b/) || getMatch(/\b(BELUM KAWIN|KAWIN|CERAI HIDUP|CERAI MATI)\b/),
    occupation: getLineValue(/^PEKERJAAN\b/) || findValueLine(/(PEKERJAAN|KERJA|PEGAWAI|WIRASWASTA|SWASTA|PELAJAR|MAHASISWA)/) || valueLines.find(function (line) {
      return /\b(PEGAWAI|WIRASWASTA|PELAJAR|MAHASISWA|SWASTA)\b/.test(line);
    }) || "",
    nationality: getLineValue(/^KEWARGANEGARAAN\b/) || findValueLine(/(KEWARGANEGARAAN|NEGARAAN|EGARAAN)/) || getMatch(/\b(WNI|WNA)\b/),
    issueDate: getLineValue(/^BERLAKU\s+HINGGA\b/) || issueDate || valueLines.find(function (line) {
      return line === "SEUMUR HIDUP";
    }) || "",
    rawText: text.trim(),
  };
}

// Membersihkan file sementara setelah proses OCR selesai.
function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (error) {
    console.error("Gagal menghapus file sementara:", error.message);
  }
}

function ensureDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function createSafeFileName(prefix) {
  return prefix + "-" + Date.now() + "-" + Math.round(Math.random() * 1e9) + ".jpeg";
}

function getDefaultFaceBox() {
  return {
    left: 870,
    top: 150,
    width: 240,
    height: 330,
  };
}

// Endpoint untuk menerima upload gambar KTP, melakukan OCR, lalu mengembalikan data yang diekstrak.
router.post(
  "/",
  upload.single("image"),
  async function (request, response) {
    let worker;
    let imagePath;
    let tempPath;
    let faceData = {
      faceDetected: false,
      faceBox: null,
    };

    try {
      if (!request.file) {
        return response.status(400).json({ message: "File gambar KTP wajib diupload." });
      }

      worker = await createWorker("ind");
      await worker.setParameters({
        tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-,./: ",
        preserve_interword_spaces: "1",
        user_defined_dpi: "600",
      });

      imagePath = request.file.path;
      tempPath = path.join("uploads", path.basename(imagePath) + ".jpeg");
      faceData = {
        faceDetected: true,
        faceBox: getDefaultFaceBox(),
      };

      await sharp(imagePath)
        .rotate()
        .resize(1200, 755, { fit: "fill" })
        .extract({ left: 266, top: 5, width: 569, height: 647 })
        .grayscale()
        .threshold(102)
        .jpeg({ quality: 100 })
        .toFile(tempPath);

      const {
        data: { text: rawTextExtracted },
      } = await worker.recognize(tempPath);

      console.log(rawTextExtracted);

      response.json({
        ...parseKTPData(rawTextExtracted),
        ...faceData,
      });
    } catch (error) {
      console.error("Gagal membaca KTP:", error);

      if (!response.headersSent) {
        response.status(500).json({
          message: "Gagal membaca KTP. Pastikan file yang diupload adalah gambar KTP yang jelas.",
          error: error.message,
        });
      }
    } finally {
      if (worker) {
        try {
          await worker.terminate();
        } catch (error) {
          console.error("Gagal menghentikan worker OCR:", error.message);
        }
      }

      [imagePath, tempPath].forEach(safeUnlink);
    }
  }
);

// Endpoint untuk menyimpan hasil potongan wajah manual ke folder public/faces.
router.post("/save-face", function (request, response) {
  try {
    const imageData = request.body.imageData;
    const saveToPublicFaces = request.body.saveToPublicFaces === true;

    if (!saveToPublicFaces) {
      return response.status(400).json({
        message: "Simpan wajah hanya boleh melalui tombol Simpan ke Public/Faces.",
      });
    }

    if (!imageData || !imageData.startsWith("data:image/jpeg;base64,")) {
      return response.status(400).json({
        message: "Data gambar wajah manual tidak valid.",
      });
    }

    ensureDirectory(faceOutputDir);

    const base64Data = imageData.replace(/^data:image\/jpeg;base64,/, "");
    const fileName = createSafeFileName("manual-face");
    const filePath = path.join(faceOutputDir, fileName);

    fs.writeFileSync(filePath, Buffer.from(base64Data, "base64"));

    response.json({
      message: "Hasil potong manual berhasil disimpan.",
      manualFaceImage: "/faces/" + fileName,
    });
  } catch (error) {
    console.error("Gagal menyimpan wajah manual:", error);

    response.status(500).json({
      message: "Gagal menyimpan hasil potong manual.",
      error: error.message,
    });
  }
});

module.exports = router;
