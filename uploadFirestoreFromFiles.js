// server.js
import path from "path";
import fs from "fs";
import admin from "firebase-admin";
import csv from "csv-parser";

// ---- CONFIG ----
const SERVICE_ACCOUNT = JSON.parse(fs.readFileSync("./serviceAccount.json", "utf8"));

const FILES = {
  client: "client.csv",
  test: "test.csv",
  questions: "questions.csv",
  students: "students.csv",
};

admin.initializeApp({
  credential: admin.credential.cert(SERVICE_ACCOUNT),
});
const db = admin.firestore();

// Helper: Load CSV from local file
async function loadCSV(filename) {
  const filePath = path.join(__dirname, filename);
  return new Promise((resolve, reject) => {
    const results = [];
    fs.createReadStream(filePath)
      .pipe(csv())
      .on("data", (row) => results.push(row))
      .on("end", () => resolve(results))
      .on("error", (err) => reject(err));
  });
}

async function uploadData() {
  console.log("📥 Reading local CSV files...");

  const [clientRows, testRows, questionRows, studentRows] = await Promise.all([
    loadCSV(FILES.client),
    loadCSV(FILES.test),
    loadCSV(FILES.questions),
    loadCSV(FILES.students),
  ]);

  if (!clientRows.length || !testRows.length) {
    console.error("❌ Missing client or test data in CSV files");
    return;
  }

  const client = clientRows[0]; // Only 1 client expected
  const test = testRows[0];     // Only 1 test expected

  // ---- Upsert Client ----
  console.log("⬆️ Upserting client:", client.id);
  const clientRef = db.collection("clients").doc(client.id);
  await clientRef.set({
    id: client.id,
    name: client.name,
    address: client.address,
    logo: client.logo,
    username: client.username,
    password: client.password,
  }, { merge: true });

  // ---- Upsert Test ----
  console.log("⬆️ Upserting test:", test.id);
  const testRef = clientRef.collection("tests").doc(test.id);
  await testRef.set({
    id: test.id,
    clientId: client.id,
    name: test.name,
    duration: Number(test.duration),
    totalMarks: Number(test.totalMarks),
    instructions: test.instructions ? test.instructions.split("|") : [],
    random: test.random === "true",
  }, { merge: true });

  // ---- Sync Questions ----
  console.log("⬆️ Syncing questions...");
  const questionIdsInCSV = questionRows.map((q) => q.id);
  const questionSnapshot = await testRef.collection("questions").get();

  // Delete old questions
  for (const doc of questionSnapshot.docs) {
    if (!questionIdsInCSV.includes(doc.id)) {
      console.log("🗑️ Deleting old question:", doc.id);
      await doc.ref.delete();
    }
  }

  // Upsert questions
  for (const q of questionRows) {
    const qRef = testRef.collection("questions").doc(q.id);
    await qRef.set({
      id: q.id,
      q: q.q,
      options: [q.optionA, q.optionB, q.optionC, q.optionD].filter(Boolean),
      image: q.image || null,
      answer: q.answer,
      weight: q.weight ? Number(q.weight) : 1,
      negative: q.negative ? Number(q.negative) : 0,
      random: q.random === "true",
    });
  }

  // ---- Sync Students ----
  console.log("⬆️ Syncing students...");
  const studentIdsInCSV = studentRows.map((s) => s.username);
  const studentSnapshot = await testRef.collection("students").get();

  // Delete old students
  for (const doc of studentSnapshot.docs) {
    if (!studentIdsInCSV.includes(doc.id)) {
      console.log("🗑️ Deleting old student:", doc.id);
      await doc.ref.delete();
    }
  }

  // Upsert students
  for (const s of studentRows) {
    const sRef = testRef.collection("students").doc(s.username);

    // always required
    const studentData = {
      username: s.username,
      password: s.password,
      name: s.name,
    };

    // optional
    if (s.testStartedIso) studentData.testStartedIso = s.testStartedIso;
    if (s.testCompletedIso) studentData.testCompletedIso = s.testCompletedIso;
    if (s.score) studentData.score = Number(s.score);

    if (s.answers) {
      studentData.answers = s.answers.split("|").map((a) => {
        const [qid, selected, iscorrect] = a.split("::");
        return {
          qid: Number(qid),
          selected,
          iscorrect: iscorrect === "true",
        };
      });
    }

    await sRef.set(studentData);
  }

  console.log("✅ Upload + Cleanup complete!");
}

uploadData().catch(console.error);