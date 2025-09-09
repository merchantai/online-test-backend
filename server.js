import express from "express";
import cors from "cors";
import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import admin from "firebase-admin";

// Load environment variables
dotenv.config();

const app = express();
app.use(cors({ origin: true }));
app.use(express.json());

// ---------- Firebase Admin ----------
admin.initializeApp({
  credential: admin.credential.cert("./serviceAccount.json"),
});
const db = admin.firestore();

// ---------- Utils ----------
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";

function signJwt(payload, expiresIn = "2h") {
  return jwt.sign(payload, JWT_SECRET, { algorithm: "HS256", expiresIn });
}

function verifyJwt(req, res, next) {
  const hdr = req.headers.authorization || "";
  const m = hdr.match(/^Bearer\s+(.+)$/i);
  if (!m) return res.status(401).json({ ok: false, error: "missing_bearer" });
  try {
    req.user = jwt.verify(m[1], JWT_SECRET, { algorithms: ["HS256"] });
    return next();
  } catch (err) {
    return res.status(401).json({ ok: false, error: err, message: "invalid_token" });
  }
}

function requireRole(role) {
  return (req, res, next) => {
    if (!req.user || req.user.role !== role) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }
    return next();
  };
}

function toBool(v, d = false) {
  if (typeof v === "boolean") return v;
  const s = String(v || "").trim().toLowerCase();
  if (["true", "1", "yes", "y"].includes(s)) return true;
  if (["false", "0", "no", "n", ""].includes(s)) return false;
  return d;
}

function numOr(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

// ---------- AUTH: Admin login ----------
app.post("/auth/admin/login", async (req, res) => {
  try {
    const { clientId, username, password } = req.body || {};
    if (!clientId || !username || !password) {
      return res.status(400).json({ ok: false, error: "missing_fields" });
    }

    const snap = await db.collection("clients").doc(clientId).get();
    if (!snap.exists) {
      return res.status(404).json({ ok: false, error: "client_not_found" });
    }
    const client = snap.data();

    if (
      String(client.username) !== String(username) ||
      String(client.password) !== String(password)
    ) {
      return res.status(401).json({ ok: false, error: "invalid_credentials" });
    }

    const token = signJwt({ role: "admin", clientId, username }, "4h");
    return res.json({
      ok: true,
      token,
      name: client.name,
      username: client.username,
      address: client.address,
      logo: client.logo,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err) });
  }
});

// ---------- AUTH: Student login ----------
app.post("/auth/student/login", async (req, res) => {
  try {
    const { clientId, testId, username, password } = req.body || {};
    if (!clientId || !testId || !username || !password) {
      return res.status(400).json({ ok: false, error: "missing_fields" });
    }
    const snapshot = await db.collection('clients')
      .doc(clientId).collection('tests')
      .doc(testId).collection('students')
      .where('username', '==', username)
      .limit(1).get();

    if (snapshot.size < 1) return res.status(404).json({ ok: false, error: "student_not_found" });

    const student = snapshot.docs[0].data();
    if (student.password !== password) return res.status(401).json({ ok: false, error: "invalid_credentials" });
    if (student.testCompletedISO) return res.status(409).json({ ok: false, error: "test_taker" });
    
    const token = signJwt({ role: "student", clientId, testId, username }, "4h");
    return res.json({
      ok: true,
      token,
      student: {
        username,
        name: student.name || "",
        testStartedISO: student.testStartedISO || "",
        testCompletedISO: student.testCompletedISO || "",
        score: student.score || "",
      },
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err) });
  }
});

// ---------- PUBLIC: Get client ----------
app.get("/client/:clientId", async (req, res) => {
  try {
    const { clientId } = req.params;
    const snap = await db.collection("clients").doc(clientId).get();
    if (!snap.exists) return res.status(404).json({ ok: false, error: "not_found" });
    const c = snap.data();
    return res.json({
      ok: true,
      client: {
        id: clientId,
        name: c.name || "",
        logoUrl: c.logoUrl || "",
        address: c.address || "",
      },
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err) });
  }
});

// ---------- PROTECTED: Get test details ----------
app.get("/tests/:clientId/:testId", verifyJwt, async (req, res) => {
  try {
    const { clientId, testId } = req.params;
    if (req.user.role === "admin" && req.user.clientId !== clientId) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }
    if (
      req.user.role === "student" &&
      (req.user.clientId !== clientId || req.user.testId !== testId)
    ) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }

    const testSnap = await db
      .collection("clients")
      .doc(clientId)
      .collection("tests")
      .doc(testId)
      .get();

    if (!testSnap.exists) return res.status(404).json({ ok: false, error: "not_found" });

    const t = testSnap.data();
    return res.json({
      ok: true,
      test: {
        id: t.id,
        name: t.name || "",
        instructions: t.instructions || [],
        duration: numOr(t.duration, 60),
        random: toBool(t.random, false),
        totalMarks: numOr(t.totalMarks, 100)
      },
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err) });
  }
});

// ---------- PROTECTED: Get questions ----------
app.get("/questions/:clientId/:testId", verifyJwt, async (req, res) => {
  try {
    const { clientId, testId } = req.params;
    if (req.user.role === "admin" && req.user.clientId !== clientId) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }
    if (
      req.user.role === "student" &&
      (req.user.clientId !== clientId || req.user.testId !== testId)
    ) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }

    const qsSnap = await db
      .collection("clients")
      .doc(clientId)
      .collection("tests")
      .doc(testId)
      .collection("questions")
      .get();

    const questions = qsSnap.docs.map((d) => {
      const q = d.data();
      return {
        qid: q.id,
        question: q.q || "",
        options: {
          A: q.options[0],
          B: q.options[1],
          C: q.options[2],
          D: q.options[3],
        },
        answer: q.answer,
        weight: numOr(q.weight, 1),
        negative: numOr(q.negative, 0),
        imageUrl: q.image || "",
        randon: toBool(q.random, false),
      };
    });

    return res.json({ ok: true, questions });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err) });
  }
});

// ---------- PROTECTED (student): start test ----------
// app.post(
//   "/tests/:clientId/:testId/start",
//   verifyJwt,
//   requireRole("student"),
//   async (req, res) => {
//     try {
//       const { clientId, testId } = req.params;
//       const { username } = req.user;

//       if (req.user.clientId !== clientId || req.user.testId !== testId) {
//         return res.status(403).json({ ok: false, error: "forbidden" });
//       }

//       const studentRef = db
//         .collection("clients")
//         .doc(clientId)
//         .collection("tests")
//         .doc(testId)
//         .collection("students")
//         .doc(username);

//       const nowISO = new Date().toISOString();
//       await studentRef.set({ testStartedISO: nowISO }, { merge: true });

//       return res.json({ ok: true, testStartedISO: nowISO });
//     } catch (err) {
//       return res.status(500).json({ ok: false, error: String(err) });
//     }
//   }
// );

// ---------- PROTECTED (student): submit results ----------
app.post(
  "/tests/:clientId/:testId/submit",
  verifyJwt,
  requireRole("student"),
  async (req, res) => {
    try {
      const { clientId, testId } = req.params;
      const { username } = req.user;
      const { answers } = req.body || {};
      if (!Array.isArray(answers)) {
        return res.status(400).json({ ok: false, error: "answers_array_required" });
      }
      if (req.user.clientId !== clientId || req.user.testId !== testId) {
        return res.status(403).json({ ok: false, error: "forbidden" });
      }

      const qsSnap = await db
        .collection("clients")
        .doc(clientId)
        .collection("tests")
        .doc(testId)
        .collection("questions")
        .get();

      const byId = {};
      qsSnap.docs.forEach((d) => (byId[d.id] = d.data()));

      let totalScore = 0;
      let maxScore = 0;
      const detailed = [];

      answers.forEach((a) => {
        const q = byId[a.qid];
        if (!q) return;
        const weight = numOr(q.weight, 1);
        const negative = numOr(q.negative, 0);
        const correct = String(q.correct || "").trim().toUpperCase();
        const chosen = String(a.chosen || "").trim().toUpperCase();

        maxScore += weight;
        let awarded = 0,
          isCorrect = false;
        if (!chosen) {
          awarded = 0;
        } else if (chosen === correct) {
          awarded = weight;
          isCorrect = true;
        } else {
          awarded = -negative;
        }

        totalScore += awarded;
        detailed.push({
          qid: String(a.qid),
          chosen,
          correct,
          weight,
          negative,
          awarded,
          isCorrect,
        });
      });

      const completionISO = new Date().toISOString();

      const studentRef = db
        .collection("clients")
        .doc(clientId)
        .collection("tests")
        .doc(testId)
        .collection("students")
        .doc(username);

      await studentRef.set(
        {
          testCompletedISO: completionISO,
          score: totalScore,
          answersJSON: JSON.stringify({
            testId,
            username,
            answers: detailed,
            maxScore,
            totalScore,
          }),
        },
        { merge: true }
      );

      return res.json({
        ok: true,
        totalScore,
        maxScore,
        completionISO,
        answers: detailed,
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: String(err) });
    }
  }
);

// ---------- Start server ----------
const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});