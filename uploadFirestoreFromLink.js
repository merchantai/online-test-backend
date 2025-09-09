import fs from "fs";
import admin from "firebase-admin";
import fetch from "node-fetch";
import csv from "csv-parser";
import { Readable } from "stream";

// ---- CONFIG ----
const SHEET_ID = "13QJAYF9Zv9HGapdViWBJvuchx4oLoH5OOR7A4uzOsk8"; // Replace with your Sheet ID
const TAB_GIDS = {
  client: "902795592",   // gid of client tab
  test: "902899976",     // gid of test tab
  questions: "1927304131",// gid of questions tab
  students: "1397943324", // gid of students tab
};
const SERVICE_ACCOUNT = JSON.parse(fs.readFileSync("./serviceAccount.json", "utf8"));


admin.initializeApp({
  credential: admin.credential.cert(SERVICE_ACCOUNT),
});
const db = admin.firestore();

// Helper: Fetch CSV from Google Sheets tab
async function fetchCSV(gid) {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${gid}`;
  const res = await fetch(url);
  const text = await res.text();

  return new Promise((resolve, reject) => {
    const results = [];
    Readable.from(text)
      .pipe(csv())
      .on("data", (row) => results.push(row))
      .on("end", () => resolve(results))
      .on("error", (err) => reject(err));
  });
}

async function uploadData() {
  console.log("📥 Fetching CSVs...");

  const [clientRows, testRows, questionRows, studentRows] = await Promise.all([
    fetchCSV(TAB_GIDS.client),
    fetchCSV(TAB_GIDS.test),
    fetchCSV(TAB_GIDS.questions),
    fetchCSV(TAB_GIDS.students),
  ]);

  if (!clientRows.length || !testRows.length) {
    console.error("❌ Missing client or test data");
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
  const questionIdsInSheet = questionRows.map((q) => q.id);
  const questionSnapshot = await testRef.collection("questions").get();

  // Delete questions not in sheet
  for (const doc of questionSnapshot.docs) {
    if (!questionIdsInSheet.includes(doc.id)) {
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
  const studentIdsInSheet = studentRows.map((s) => s.username);
  const studentSnapshot = await testRef.collection("students").get();

  // Delete students not in sheet
  for (const doc of studentSnapshot.docs) {
    if (!studentIdsInSheet.includes(doc.id)) {
      console.log("🗑️ Deleting old student:", doc.id);
      await doc.ref.delete();
    }
  }

  // Upsert students
  for (const s of studentRows) {
    const sRef = testRef.collection("students").doc(s.username);

    // always required fields
    const studentData = {
      username: s.username,
      password: s.password,
      name: s.name,
    };

    // optional fields (only if present)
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