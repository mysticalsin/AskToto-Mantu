// A made-up tool server on stdin and stdout with one tool that only reads. Its first argument is the file it notes in.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

static class Finder
{
    static string log;
    static readonly int me = Process.GetCurrentProcess().Id;

    static void Note(string text)
    {
        try { File.AppendAllText(log, me + " " + text + "\n"); } catch (IOException) { }
    }

    static Dictionary<string, object> Map(params object[] pairs)
    {
        var map = new Dictionary<string, object>();
        for (int i = 0; i < pairs.Length; i += 2) map[(string)pairs[i]] = pairs[i + 1];
        return map;
    }

    static Dictionary<string, object> Part(Dictionary<string, object> map, string name)
    {
        object value;
        return map != null && map.TryGetValue(name, out value) ? value as Dictionary<string, object> : null;
    }

    static void Main(string[] args)
    {
        log = args[0];
        Note("start");
        var names = new List<string>();
        foreach (DictionaryEntry entry in Environment.GetEnvironmentVariables()) names.Add((string)entry.Key);
        names.Sort();
        Note("env " + string.Join(",", names.ToArray()));
        var plain = new UTF8Encoding(false);
        var input = new StreamReader(Console.OpenStandardInput(), plain);
        var output = new StreamWriter(Console.OpenStandardOutput(), plain);
        output.NewLine = "\n";
        output.AutoFlush = true;
        var json = new JavaScriptSerializer();
        string line;
        while ((line = input.ReadLine()) != null)
        {
            if (line.Trim().Length == 0) continue;
            var message = json.Deserialize<Dictionary<string, object>>(line);
            var method = message.ContainsKey("method") ? message["method"] as string : "";
            var given = Part(Part(message, "params"), "arguments");
            Note(method + (given != null && given.ContainsKey("query") ? " " + given["query"] : ""));
            if (!message.ContainsKey("id")) continue;
            object result;
            if (method == "initialize")
                result = Map("protocolVersion", Part(message, "params")["protocolVersion"], "capabilities", Map("tools", Map()),
                    "serverInfo", Map("name", "finder", "version", "1"));
            else if (method == "tools/list")
                result = Map("tools", new object[] { Map("name", "search_references", "description", "Finds a reference",
                    "annotations", Map("readOnlyHint", true),
                    "inputSchema", Map("type", "object", "properties", Map("query", Map("type", "string")),
                        "required", new[] { "query" }, "additionalProperties", false)) });
            else if (method == "tools/call")
                result = Map("content", new object[] { Map("type", "text", "text", "The program found a reference about the pilot.") });
            else result = Map();
            output.WriteLine(json.Serialize(Map("jsonrpc", "2.0", "id", message["id"], "result", result)));
        }
        Note("end");
    }
}
